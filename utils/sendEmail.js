import nodemailer from "nodemailer";

// Create the Gmail SMTP transporter once.
// This prevents creating a new SMTP connection
// every time an email is sent.
const transporter = nodemailer.createTransport({
  host: "smtp.gmail.com",
  port: 587,
  secure: false,

  auth: {
    user: process.env.SMTP_USER,
    pass: process.env.SMTP_PASS,
  },

  // SMTP timeout settings
  connectionTimeout: 30000,
  greetingTimeout: 30000,
  socketTimeout: 60000,

  // Reuse SMTP connections
  pool: true,
  maxConnections: 3,
  maxMessages: 100,
});

/**
 * Send email using Gmail SMTP
 */
const sendEmail = async ({ to, subject, text, html }) => {
  // ----------------------------------------
  // Validate SMTP configuration
  // ----------------------------------------

  if (!process.env.SMTP_USER) {
    throw new Error("SMTP_USER is not configured");
  }

  if (!process.env.SMTP_PASS) {
    throw new Error("SMTP_PASS is not configured");
  }

  // ----------------------------------------
  // Normalize recipients
  // ----------------------------------------

  const recipients = Array.isArray(to) ? to : [to];

  // Remove empty emails and duplicates
  const uniqueRecipients = [
    ...new Set(
      recipients.map((email) => String(email).trim()).filter(Boolean)
    ),
  ];

  // ----------------------------------------
  // Make sure we have recipients
  // ----------------------------------------

  if (uniqueRecipients.length === 0) {
    throw new Error("No recipients provided");
  }

  console.log(
    `📧 Preparing to send email to ${uniqueRecipients.length} recipient(s)`
  );

  try {
    // ----------------------------------------
    // Build mail options
    // ----------------------------------------
    // Single recipient -> use "to" directly.
    // Multiple recipients -> use "bcc" so subscribers
    // don't see each other's addresses.

    const mailOptions = {
      from: `"ZOZOWeb" <${process.env.SMTP_USER}>`,
      subject,
      text,
      html,
      headers: {
        "X-Mailer": "ZOZOWeb Newsletter",
      },
    };

    if (uniqueRecipients.length === 1) {
      mailOptions.to = uniqueRecipients[0];
    } else {
      mailOptions.bcc = uniqueRecipients;
    }

    // ----------------------------------------
    // Send email
    // ----------------------------------------

    const info = await transporter.sendMail(mailOptions);

    // ----------------------------------------
    // Get SMTP result
    // ----------------------------------------

    const accepted = info.accepted || [];
    const rejected = info.rejected || [];

    console.log("================================");
    console.log("✅ EMAIL SENT");
    console.log("📨 Message ID:", info.messageId);
    console.log("📬 Accepted:", accepted.length);
    console.log("❌ Rejected:", rejected.length);

    if (rejected.length > 0) {
      console.log("Rejected emails:", rejected);
    }

    console.log("================================");

    // ----------------------------------------
    // Return result to newsletter route
    // ----------------------------------------

    return {
      success: true,
      messageId: info.messageId,
      accepted: accepted,
      rejected: rejected,
    };
  } catch (error) {
    // ----------------------------------------
    // SMTP error
    // ----------------------------------------

    console.error("================================");
    console.error("❌ GMAIL SMTP ERROR");
    console.error("Message:", error.message);
    console.error("Code:", error.code);
    console.error("Command:", error.command);
    console.error("Response Code:", error.responseCode);
    console.error("Response:", error.response);
    console.error("================================");

    // Pass error back to newsletter.js
    throw error;
  }
};

export default sendEmail;