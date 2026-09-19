import sendEmail from "../utils/sendEmail.js";

import express from 'express';
import Newsletter from '../models/Newsletter.js';
import connectDB from '../config/db.js';
import protect from "../middleware/authMiddleware.js";
import EmailLog from "../models/EmailLog.js";
import { v2 as cloudinary } from "cloudinary";



const router = express.Router();

cloudinary.config({
  cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
  api_key: process.env.CLOUDINARY_API_KEY,
  api_secret: process.env.CLOUDINARY_API_SECRET,
});


// ============================================================
// Helper: send emails in small concurrent batches instead of
// all-at-once. Prevents Gmail from throttling/blocking bursts,
// and gives us an accurate accepted/failed count.
// ============================================================
const BATCH_SIZE = 5;

async function sendInBatches(emails, { subject, message, html }) {
  const results = {
    sent: [],
    failed: [], // { email, error }
  };

  for (let i = 0; i < emails.length; i += BATCH_SIZE) {
    const batch = emails.slice(i, i + BATCH_SIZE);

    const batchResults = await Promise.allSettled(
      batch.map((email) =>
        sendEmail({
          to: email,
          subject,
          text: message,
          html: html || `<p>${message}</p>`,
        })
      )
    );

    batchResults.forEach((result, idx) => {
      const email = batch[idx];
      if (result.status === "fulfilled") {
        results.sent.push(email);
        console.log(`✅ Sent to: ${email}`);
      } else {
        results.failed.push({ email, error: result.reason?.message || "Unknown error" });
        console.error(`❌ Failed: ${email}:`, result.reason?.message);
      }
    });
  }

  return results;
}


// ✅ PUBLIC - Subscribe
router.post('/', async (req, res) => {
  console.log("API HIT");
  try {
    await connectDB();

    const { email } = req.body;
    if (!email) return res.status(400).json({ error: 'Email is required' });

    const existing = await Newsletter.findOne({ email });
    if (existing) return res.status(400).json({ error: 'Email already subscribed' });

    const newSubscriber = new Newsletter({ email });
    await newSubscriber.save();

    res.status(200).json({ message: 'Subscribed successfully' });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: error.message });
  }
});

// ✅ PROTECTED - Get all subscribers
router.get("/", protect, async (req, res) => {
  try {
    await connectDB();
    const subscribers = await Newsletter.find()
      .sort({ subscribedAt: -1 })
      .select("email subscribedAt");
    res.status(200).json(subscribers);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: error.message });
  }
});

// ✅ PROTECTED - Send email to all subscribers (batched)
router.post("/send", protect, async (req, res) => {
  const { subject, message, html, imageBase64 } = req.body;

  try {
    await connectDB();
    console.log("📩 Send email API HIT");

    if (!subject || !message) {
      return res.status(400).json({
        success: false,
        error: "Subject and message are required",
      });
    }

    const subscribers = await Newsletter.find().select("email -_id");

    if (!subscribers.length) {
      return res.status(400).json({
        success: false,
        error: "No subscribers found",
      });
    }

    const emails = subscribers.map((sub) => sub.email);
    console.log("📧 Total subscribers:", emails.length);

    // ✅ Respond immediately — don't wait for emails to finish
    res.status(200).json({
      success: true,
      message: `Sending emails to ${emails.length} subscribers...`,
    });

    // ✅ Send emails AFTER responding (background), in batches
    const { sent, failed } = await sendInBatches(emails, { subject, message, html });

    const status = failed.length === 0 ? "success" : (sent.length === 0 ? "failed" : "partial");

    await EmailLog.create({
      subject,
      message,
      sentTo: sent.length,
      hasImage: !!imageBase64,
      imageUrl: imageBase64 || null,
      status,
      error: failed.length > 0 ? JSON.stringify(failed) : undefined,
    });

    console.log(`✅ Done. Sent: ${sent.length}, Failed: ${failed.length}`);
    // Note: the HTTP response was already sent above, so sent/failed
    // counts here only get written to EmailLog, not returned to the client.
    // If you need live results client-side, poll GET /logs afterward.

  } catch (error) {
    console.error("❌ EMAIL SEND ERROR:", error);

    if (!res.headersSent) {
      await EmailLog.create({
        subject: subject || "Unknown",
        message: message || "Unknown",
        sentTo: 0,
        hasImage: false,
        imageUrl: null,
        status: "failed",
        error: error.message,
      });

      return res.status(500).json({
        success: false,
        error: error.message,
      });
    }
  }
});

// ✅ PROTECTED - Get email send history logs
router.get("/logs", protect, async (req, res) => {
  try {
    await connectDB();
    const logs = await EmailLog.find().sort({ sentAt: -1 });
    res.status(200).json(logs);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// ✅ Upload image, returns a hosted URL
router.post("/upload-image", protect, async (req, res) => {
  try {
    const { imageBase64 } = req.body;
    if (!imageBase64) return res.status(400).json({ error: "No image provided" });

    const result = await cloudinary.uploader.upload(imageBase64, {
      folder: "newsletter",
    });

    res.status(200).json({ url: result.secure_url });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});


export default router;