import nodemailer from "nodemailer";

// ============================================================
// SINGLETON TRANSPORTER
// ------------------------------------------------------------
// Prevents duplicate transporters (and duplicate SMTP pools)
// being created on hot-reload (dev servers, nodemon, Next.js
// API routes) or accidental multiple imports. This is a very
// common cause of "sometimes it sends, sometimes it doesn't."
// ============================================================

const IS_SERVERLESS = Boolean(
  process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME || process.env.NETLIFY
);

function createTransporter() {
  return nodemailer.createTransport({
    host: "smtp.gmail.com",
    port: 587,
    secure: false,

    auth: {
      user: process.env.SMTP_USER,
      pass: process.env.SMTP_PASS,
    },

    connectionTimeout: 30000,
    greetingTimeout: 30000,
    socketTimeout: 60000,

    // Pooling only makes sense on a long-lived server process.
    // On serverless platforms, each invocation is short-lived and
    // pooled sockets can go stale or get killed mid-flight,
    // causing intermittent failures.
    pool: !IS_SERVERLESS,
    maxConnections: IS_SERVERLESS ? 1 : 3,
    maxMessages: IS_SERVERLESS ? 1 : 100,
  });
}

// Reuse the transporter across hot-reloads in dev, and across
// invocations in a long-lived server. globalThis survives
// module re-evaluation; a fresh module import does not.
function getTransporter() {
  if (!globalThis.__smtpTransporter) {
    const transporter = createTransporter();

    transporter.on("error", (err) => {
      console.error("⚠️  SMTP pool error (will recreate on next send):", err.message);
      // Force recreation on the next getTransporter() call
      globalThis.__smtpTransporter = null;
    });

    globalThis.__smtpTransporter = transporter;
  }

  return globalThis.__smtpTransporter;
}

// ============================================================
// RETRY HELPER
// ------------------------------------------------------------
// Handles the class of errors that are transient: stale pooled
// sockets, brief network blips, Gmail rate-limit hiccups.
// ============================================================

const RETRYABLE_CODES = new Set([
  "ECONNRESET",
  "ETIMEDOUT",
  "ESOCKET",
  "EPIPE",
  "ECONNECTION",
]);

function isRetryable(error) {
  if (RETRYABLE_CODES.has(error.code)) return true;
  // Gmail sometimes responds 421/450 for "try again later"
  if (error.responseCode === 421 || error.responseCode === 450) return true;
  return false;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// ============================================================
// PUBLIC API
// ============================================================

/**
 * Send email using Gmail SMTP.
 * Automatically retries once on transient connection errors,
 * forcing a fresh transporter if the pooled one appears dead.
 */
export const sendEmail = async ({ to, subject, text, html }) => {
  if (!process.env.SMTP_USER) {
    throw new Error("SMTP_USER is not configured");
  }
  if (!process.env.SMTP_PASS) {
    throw new Error("SMTP_PASS is not configured");
  }

  const recipients = Array.isArray(to) ? to : [to];
  const uniqueRecipients = [
    ...new Set(recipients.map((email) => String(email).trim()).filter(Boolean)),
  ];

  if (uniqueRecipients.length === 0) {
    throw new Error("No recipients provided");
  }

  console.log(`📧 Preparing to send email to ${uniqueRecipients.length} recipient(s)`);

  const maxAttempts = 2;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const transporter = getTransporter();

    try {
      const info = await transporter.sendMail({
        from: `"ZOZOWeb" <${process.env.SMTP_USER}>`,
        bcc: uniqueRecipients,
        subject,
        text,
        html,
        headers: {
          "X-Mailer": "ZOZOWeb Newsletter",
        },
      });

      const accepted = info.accepted || [];
      const rejected = info.rejected || [];

      console.log("================================");
      console.log("✅ EMAIL SENT");
      console.log("📨 Message ID:", info.messageId);
      console.log("📬 Accepted:", accepted.length);
      console.log("❌ Rejected:", rejected.length);
      if (rejected.length > 0) console.log("Rejected emails:", rejected);
      console.log("================================");

      return {
        success: true,
        messageId: info.messageId,
        accepted,
        rejected,
      };
    } catch (error) {
      console.error("================================");
      console.error(`❌ GMAIL SMTP ERROR (attempt ${attempt}/${maxAttempts})`);
      console.error("Message:", error.message);
      console.error("Code:", error.code);
      console.error("Command:", error.command);
      console.error("Response Code:", error.responseCode);
      console.error("Response:", error.response);
      console.error("================================");

      // If it looks like a dead pooled connection, discard it so
      // the next attempt (or next call) builds a fresh one.
      if (isRetryable(error)) {
        globalThis.__smtpTransporter = null;
      }

      const isLastAttempt = attempt === maxAttempts;
      if (isLastAttempt || !isRetryable(error)) {
        throw error;
      }

      console.log(`↻ Retrying in 1.5s (attempt ${attempt + 1}/${maxAttempts})...`);
      await sleep(1500);
    }
  }
};

/**
 * Call this once at server startup (not per-request) to confirm
 * SMTP credentials/connection are valid. Cheap way to catch
 * misconfiguration before it shows up as "email sometimes fails."
 */
export const verifyMailer = async () => {
  const transporter = getTransporter();
  try {
    await transporter.verify();
    console.log("✅ SMTP connection verified");
    return true;
  } catch (error) {
    console.error("❌ SMTP verification failed:", error.message);
    return false;
  }
};