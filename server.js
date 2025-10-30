// server.js
require('dotenv').config();
const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const { Pool } = require('pg');
const Stripe = require('stripe');
const { GoogleGenerativeAI } = require('@google/generative-ai');

const app = express();
const PORT = process.env.PORT || 5000;

// === DATABASE SETUP ===
const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
});

// Create applications table if not exists
async function initializeDatabase() {
  try {
    await pool.query(`
      CREATE EXTENSION IF NOT EXISTS "uuid-ossp";
      CREATE TABLE IF NOT EXISTS applications (
        id SERIAL PRIMARY KEY,
        tracking_id UUID DEFAULT uuid_generate_v4() UNIQUE,
        first_name TEXT NOT NULL,
        last_name TEXT NOT NULL,
        email TEXT NOT NULL,
        nationality TEXT NOT NULL,
        passport_number TEXT NOT NULL,
        visa_type TEXT NOT NULL,
        travel_date TIMESTAMP NOT NULL,
        fee NUMERIC NOT NULL,
        status TEXT DEFAULT 'submitted',
        payment_intent_id TEXT,
        created_at TIMESTAMP DEFAULT NOW()
      );
    `);
    console.log('✅ Database initialized');
  } catch (err) {
    console.error('❌ Database init failed:', err);
  }
}
initializeDatabase();

// === MIDDLEWARE ===
app.use(helmet());
app.use(cors({
  origin: [
    'https://http://evisazimbabwe.co.zw/',
    'https://www.http://evisazimbabwe.co.zw/'
    // Add your 25 Cent Hosting domain here
  ]
}));
app.use(express.json({ limit: '10mb' }));

// === SERVICES ===
const stripe = new Stripe(process.env.STRIPE_SECRET_KEY, { apiVersion: '2024-06-20' });
const genAI = new GoogleGenerativeAI(process.env.GEMINI_API_KEY);
const model = genAI.getGenerativeModel({ model: "gemini-1.5-flash" });

// === HELPERS ===
function calculateFee(visaType) {
  const fees = {
    tourist: 60,
    business: 120,
    investor: 500
  };
  return fees[visaType] || 60;
}

// === ENDPOINT 1: Submit Application ===
app.post('/api/applications', async (req, res) => {
  try {
    const { firstName, lastName, email, nationality, passportNumber, visaType, travelDate } = req.body;

    // Basic validation
    if (!firstName || !lastName || !email || !passportNumber || !visaType || !travelDate) {
      return res.status(400).json({ error: 'Missing required fields' });
    }

    const fee = calculateFee(visaType);

    // Optional: Create Stripe payment intent
    let paymentIntentId = null;
    if (process.env.STRIPE_SECRET_KEY) {
      try {
        const paymentIntent = await stripe.paymentIntents.create({
          amount: Math.round(fee * 100),
          currency: 'usd',
          description: 'Zimbabwe e-Visa Fee'
        });
        paymentIntentId = paymentIntent.id;
      } catch (err) {
        console.warn('Stripe error (non-fatal):', err.message);
      }
    }

    // Save to database
    const result = await pool.query(
      `INSERT INTO applications 
       (first_name, last_name, email, nationality, passport_number, visa_type, travel_date, fee, payment_intent_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       RETURNING tracking_id, fee, status`,
      [firstName, lastName, email, nationality, passportNumber, visaType, new Date(travelDate), fee, paymentIntentId]
    );

    res.status(201).json({
      trackingId: result.rows[0].tracking_id,
      fee: parseFloat(result.rows[0].fee),
      status: result.rows[0].status
    });
  } catch (error) {
    console.error('Application submission error:', error);
    res.status(500).json({ error: 'Failed to submit application' });
  }
});

// === ENDPOINT 2: Get Application Status ===
app.get('/api/applications/:trackingId', async (req, res) => {
  try {
    const { trackingId } = req.params;
    const result = await pool.query(
      `SELECT tracking_id, first_name, last_name, visa_type, status, fee, created_at 
       FROM applications 
       WHERE tracking_id = $1`,
      [trackingId]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Application not found' });
    }

    res.json(result.rows[0]);
  } catch (error) {
    console.error('Status fetch error:', error);
    res.status(500).json({ error: 'Failed to fetch application' });
  }
});

// === ENDPOINT 3: Chat with Orion (Secure AI Proxy) ===
app.post('/api/chat', async (req, res) => {
  try {
    const { message } = req.body;
    if (!message || typeof message !== 'string') {
      return res.status(400).json({ error: 'Valid message is required' });
    }

    const prompt = `
      You are Orion, an elite Zimbabwe immigration consultant.
      Answer professionally, concisely, and only about Zimbabwe visas.
      Do not disclose internal processes or sensitive data.
      User question: ${message}
    `;

    const result = await model.generateContentStream(prompt);

    // Stream response to client
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');

    for await (const chunk of result.stream) {
      const text = chunk.text();
      res.write(text);
    }
    res.end();
  } catch (error) {
    console.error('Gemini error:', error);
    res.status(500).json({ error: 'AI service unavailable' });
  }
});

// === HEALTH CHECK ===
app.get('/health', (req, res) => {
  res.json({ status: 'OK', timestamp: new Date().toISOString() });
});

// === START SERVER ===
app.listen(PORT, () => {
  console.log(`✅ Orion Backend running on port ${PORT}`);
  console.log(`📡 Health check: http://localhost:${PORT}/health`);
});
