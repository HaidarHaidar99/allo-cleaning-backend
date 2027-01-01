const express = require('express');
const router = express.Router();
const { db } = require('../config/firebase');
const { verifyToken } = require('../middleware/auth');
const {
  getCachedValue,
  sendCachedJson,
  invalidate,
} = require('../config/cache');

const SETTINGS_KEY = 'settings:global';

const defaultSettings = {
  // Contact details & socials
  whatsapp: '15550192834',
  email: 'info@allocleaning.com',
  phone: '+1 (555) 019-2834',
  address: '123 Sparkle Way, Clean City',
  instagram: 'https://instagram.com/allocleaning',
  facebook: 'https://facebook.com/allocleaning',
  
  // Branding: custom logo (Base64 image or URL). Empty = built-in bubbles logo.
  logoBase64: '',

  // Home Page hero
  heroImageBase64: '',
  heroTitle: 'Professional Cleaning Services for Home & Office',
  heroDescription: 'Experience the joy of a spotless environment. We deliver top-tier, reliable, and eco-friendly cleaning services tailored to your exact needs.',
  
  // Home Page stats
  stat1Number: '5,000+',
  stat1Label: 'Happy Customers',
  stat2Number: '12,000+',
  stat2Label: 'Completed Jobs',
  stat3Number: '150+',
  stat3Label: 'Vetted Cleaners',
  stat4Number: '100%',
  stat4Label: 'Satisfaction Rate',
  
  // Contact Page texts
  contactTitle: 'Contact Our Support Team',
  contactDescription: 'Have questions about our packages or need a custom cleanup quote? Leave us a message below, and our team will reach out shortly!',

  // Feature Flags
  activePages: {
    home: true,
    products: true,
    services: true,
    contact: true
  },
  
  // Hero Carousel & Offers
  heroImage2: '',
  heroImage3: '',
  heroMode: 'single', // 'single' or 'carousel'
  offers: [] // Array of { id: string, text: string, active: boolean }
};

async function loadSettings() {
  const doc = await db.collection('settings').doc('global').get();
  if (!doc.exists) return defaultSettings;
  // Return merged defaults and stored settings
  return { ...defaultSettings, ...doc.data() };
}

// GET /api/settings - Public (cached + ETag)
router.get('/', async (req, res) => {
  try {
    await sendCachedJson(req, res, SETTINGS_KEY, loadSettings);
  } catch (error) {
    console.error('Error fetching settings:', error);
    // Graceful fallback to default values on database errors
    res.status(200).json(defaultSettings);
  }
});

// PUT /api/settings - Protected (Admin only)
router.put('/', verifyToken, async (req, res) => {
  try {
    const newSettings = req.body;

    // Firestore documents are capped at 1 MiB. Fail with a clear message
    // instead of a generic error when uploaded Base64 images make it too big.
    const payloadSize = Buffer.byteLength(JSON.stringify(newSettings || {}), 'utf8');
    if (payloadSize > 950 * 1024) {
      return res.status(413).json({
        message: 'Settings are too large to save (the database limit is 1 MB per document). Use image URLs for the hero images or logo instead of large Base64 uploads.'
      });
    }

    // Overwrite/update settings document
    await db.collection('settings').doc('global').set(newSettings, { merge: true });
    invalidate(SETTINGS_KEY);

    // Re-read once through the cache so the response reflects the merged document
    const settings = await getCachedValue(SETTINGS_KEY, loadSettings);

    return res.status(200).json({
      message: 'Settings updated successfully.',
      settings
    });
  } catch (error) {
    console.error('Error updating settings:', error);
    return res.status(500).json({ message: 'Failed to update settings.' });
  }
});

module.exports = router;
