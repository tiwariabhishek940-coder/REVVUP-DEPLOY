/**
 * REVVUP v3 — Express Backend
 * PostgreSQL persistence · Multer image uploads · Razorpay escrow
 * Run: npm install && npm start
 */

const express = require('express');
const path    = require('path');
const fs      = require('fs');
const crypto  = require('crypto');
const multer  = require('multer');
const store   = require('./db');

const { readDB, writeDB, nextId } = store;

const app  = express();
const PORT = process.env.PORT || 3000;

// Upload dir: Railway volume at /data survives redeploys.
const UPLOAD_DIR = process.env.UPLOAD_DIR || path.join(__dirname, 'uploads');
if (!fs.existsSync(UPLOAD_DIR)) fs.mkdirSync(UPLOAD_DIR, { recursive: true });

app.use(express.json({ limit: '2mb' }));
app.use(express.static(path.join(__dirname, 'public'), { extensions: ['html'] }));
app.use('/uploads', express.static(UPLOAD_DIR, { maxAge: '30d', immutable: true }));

// ── AUTH ──────────────────────────────────────────────────────
function hashPassword(pwd) {
  return crypto.createHash('sha256').update(pwd + 'revvup_salt_2024').digest('hex');
}

function issueToken(userId) {
  const token = crypto.randomBytes(32).toString('hex');
  const sessions = readDB('sessions');
  sessions.push({ token, user_id: userId, created_at: new Date().toISOString() });
  // Keep the newest 5000 sessions
  writeDB('sessions', sessions.slice(-5000));
  return token;
}

function auth(req, res, next) {
  const token = (req.headers.authorization || '').replace('Bearer ', '').trim();
  const session = token && readDB('sessions').find(s => s.token === token);
  const user = session && readDB('users').find(u => u.id === session.user_id);
  if (!user)          return res.status(401).json({ error: 'Login required' });
  if (user.suspended) return res.status(403).json({ error: 'Account suspended' });
  req.user = user;
  next();
}

function adminOnly(req, res, next) {
  if (req.user.role !== 'admin') return res.status(403).json({ error: 'Admin only' });
  next();
}

const safeUser = ({ password_hash, ...u }) => u;

// ── IMAGE UPLOAD ──────────────────────────────────────────────
const upload = multer({
  storage: multer.diskStorage({
    destination: UPLOAD_DIR,
    filename: (req, file, cb) => {
      const ext  = path.extname(file.originalname).toLowerCase() || '.jpg';
      cb(null, `img_${Date.now()}_${crypto.randomBytes(4).toString('hex')}${ext}`);
    },
  }),
  limits: { fileSize: 8 * 1024 * 1024, files: 6 },
  fileFilter: (req, file, cb) => {
    const ok = ['image/jpeg','image/png','image/webp','image/gif'].includes(file.mimetype);
    cb(ok ? null : new Error('Only JPG, PNG, WebP or GIF images allowed'), ok);
  },
});

app.post('/api/upload', (req, res) => {
  // auth via middleware wrapper so multer errors return JSON
  auth(req, res, () => {
    upload.array('images', 6)(req, res, (err) => {
      if (err) return res.status(400).json({ error: err.message });
      const urls = (req.files || []).map(f => `/uploads/${f.filename}`);
      res.status(201).json({ urls });
    });
  });
});

// ── AUTH ROUTES ───────────────────────────────────────────────
app.post('/api/auth/register', (req, res) => {
  const { name, email, phone, password, business_name, city, role } = req.body;
  if (!name || !phone || !password) return res.status(400).json({ error: 'Name, phone and password required' });
  if (!/^\d{10}$/.test(String(phone))) return res.status(400).json({ error: 'Phone must be 10 digits' });
  if (String(password).length < 6)     return res.status(400).json({ error: 'Password must be at least 6 characters' });
  const users = readDB('users');
  if (users.find(u => u.phone === phone)) return res.status(409).json({ error: 'Phone already registered' });
  const user = { id: nextId(users), name, email: email || '', phone,
    business_name: business_name || '', city: city || '', role: role || 'buyer',
    password_hash: hashPassword(password), gst_verified: false,
    created_at: new Date().toISOString() };
  users.push(user);
  writeDB('users', users);
  res.status(201).json({ token: issueToken(user.id), user: safeUser(user) });
});

app.post('/api/auth/login', (req, res) => {
  const { phone, password } = req.body;
  const user = readDB('users').find(u => u.phone === phone);
  if (!user || user.password_hash !== hashPassword(password))
    return res.status(401).json({ error: 'Invalid phone or password' });
  if (user.suspended) return res.status(403).json({ error: 'Account suspended' });
  res.json({ token: issueToken(user.id), user: safeUser(user) });
});

app.get('/api/auth/me', auth, (req, res) => res.json(safeUser(req.user)));

// ── LISTINGS ──────────────────────────────────────────────────
app.get('/api/listings', (req, res) => {
  let listings = readDB('listings').filter(l => l.status === 'active');
  const { q, category, city, min, max, grade, sort, page = 1, limit = 12 } = req.query;
  if (q) {
    const ql = q.toLowerCase();
    listings = listings.filter(l =>
      l.title.toLowerCase().includes(ql) ||
      (l.description || '').toLowerCase().includes(ql) ||
      l.category.toLowerCase().includes(ql));
  }
  if (category && category !== 'All')   listings = listings.filter(l => l.category === category);
  if (city && city !== 'All Cities')    listings = listings.filter(l => l.city === city);
  if (grade && grade !== 'All')         listings = listings.filter(l => l.condition_grade === grade);
  if (min) listings = listings.filter(l => l.price >= Number(min));
  if (max) listings = listings.filter(l => l.price <= Number(max));
  if (sort === 'price_asc')  listings.sort((a,b) => a.price - b.price);
  if (sort === 'price_desc') listings.sort((a,b) => b.price - a.price);
  if (sort === 'newest' || !sort) listings.sort((a,b) => new Date(b.created_at) - new Date(a.created_at));
  const total = listings.length;
  const start = (Number(page) - 1) * Number(limit);
  res.json({ listings: listings.slice(start, start + Number(limit)), total,
    page: Number(page), pages: Math.ceil(total / Number(limit)) });
});

app.get('/api/listings/:id', (req, res) => {
  const id = Number(req.params.id);
  const listings = readDB('listings');
  const listing  = listings.find(l => l.id === id);
  if (!listing) return res.status(404).json({ error: 'Not found' });
  listing.views = (listing.views || 0) + 1;
  writeDB('listings', listings);
  const seller  = readDB('users').find(u => u.id === listing.seller_id);
  const similar = listings.filter(l => l.id !== id && l.category === listing.category && l.status === 'active').slice(0, 3);
  res.json({ listing, seller: seller ? safeUser(seller) : {}, similar,
    seller_rating: seller ? sellerRating(seller.id) : { avg:0, count:0 },
    reviews: readDB('reviews').filter(r => r.listing_id === id).slice(0, 10) });
});

app.post('/api/listings', auth, (req, res) => {
  const { title, category, description, price, original_price, condition_grade, age_years, city, emoji, images } = req.body;
  if (!title || !category || !price) return res.status(400).json({ error: 'title, category, price required' });
  const listings = readDB('listings');
  const listing = {
    id: nextId(listings), seller_id: req.user.id, seller_name: req.user.name,
    seller_business: req.user.business_name, seller_verified: req.user.gst_verified,
    title, category, description: description || '', price: Number(price),
    original_price: original_price ? Number(original_price) : null,
    condition_grade: condition_grade || 'B', age_years: age_years || 1,
    city: city || req.user.city, status: 'pending', views: 0, inquiries: 0,
    submitted_at: new Date().toISOString(),
    emoji: emoji || '📦', images: Array.isArray(images) ? images.slice(0, 6) : [],
    created_at: new Date().toISOString(),
  };
  listings.push(listing);
  writeDB('listings', listings);
  res.status(201).json(listing);
});

app.put('/api/listings/:id', auth, (req, res) => {
  const listings = readDB('listings');
  const idx = listings.findIndex(l => l.id === Number(req.params.id));
  if (idx === -1) return res.status(404).json({ error: 'Not found' });
  if (listings[idx].seller_id !== req.user.id && req.user.role !== 'admin')
    return res.status(403).json({ error: 'Forbidden' });
  const allowed = ['title','category','description','price','original_price','condition_grade','age_years','city','emoji','images'];
  allowed.forEach(k => { if (req.body[k] !== undefined) listings[idx][k] = req.body[k]; });
  // Sellers may pause/reactivate their own approved listings; admins may set any status
  if (req.body.status !== undefined) {
    if (req.user.role === 'admin') listings[idx].status = req.body.status;
    else if (['active','paused'].includes(req.body.status) &&
             ['active','paused'].includes(listings[idx].status)) listings[idx].status = req.body.status;
  }
  // Editing a rejected listing sends it back to the review queue
  if (['rejected','changes_requested'].includes(listings[idx].status)) {
    listings[idx].status = 'pending';
    listings[idx].submitted_at = new Date().toISOString();
    listings[idx].rejection_reason = null;
  }
  writeDB('listings', listings);
  res.json(listings[idx]);
});

app.delete('/api/listings/:id', auth, (req, res) => {
  let listings = readDB('listings');
  const listing = listings.find(l => l.id === Number(req.params.id));
  if (!listing) return res.status(404).json({ error: 'Not found' });
  if (listing.seller_id !== req.user.id && req.user.role !== 'admin')
    return res.status(403).json({ error: 'Forbidden' });
  writeDB('listings', listings.filter(l => l.id !== listing.id));
  res.json({ success: true });
});

// ── MESSAGES ──────────────────────────────────────────────────
app.get('/api/messages', auth, (req, res) => {
  const { listing_id } = req.query;
  let messages = readDB('messages').filter(m => m.sender_id === req.user.id || m.receiver_id === req.user.id);
  if (listing_id) messages = messages.filter(m => m.listing_id === Number(listing_id));
  res.json(messages);
});

app.get('/api/conversations', auth, (req, res) => {
  const messages = readDB('messages')
    .filter(m => m.sender_id === req.user.id || m.receiver_id === req.user.id)
    .sort((a,b) => new Date(b.created_at) - new Date(a.created_at));
  const listings = readDB('listings');
  const users    = readDB('users');
  const seen = new Set();
  const convs = [];
  for (const m of messages) {
    const key = `${m.listing_id}:${Math.min(m.sender_id, m.receiver_id)}:${Math.max(m.sender_id, m.receiver_id)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const listing = listings.find(l => l.id === m.listing_id);
    const otherId = m.sender_id === req.user.id ? m.receiver_id : m.sender_id;
    const other   = users.find(u => u.id === otherId);
    const unread  = messages.filter(x => x.listing_id === m.listing_id && x.receiver_id === req.user.id && !x.read).length;
    convs.push({ listing_id: m.listing_id, listing_title: listing?.title || 'Unknown listing',
      listing_emoji: listing?.emoji || '📦', listing_image: listing?.images?.[0] || null,
      other_name: other?.name || 'User', last_message: m.content, last_date: m.created_at, unread });
  }
  res.json(convs);
});

app.post('/api/messages', auth, (req, res) => {
  const { listing_id, receiver_id, content } = req.body;
  if (!listing_id || !receiver_id || !content)
    return res.status(400).json({ error: 'listing_id, receiver_id, content required' });
  const messages = readDB('messages');
  const msg = { id: nextId(messages), listing_id: Number(listing_id), sender_id: req.user.id,
    receiver_id: Number(receiver_id), content, read: false,
    created_at: new Date().toISOString(), sender_name: req.user.name };
  messages.push(msg);
  writeDB('messages', messages);
  const listings = readDB('listings');
  const idx = listings.findIndex(l => l.id === Number(listing_id));
  if (idx !== -1) {
    listings[idx].inquiries = (listings[idx].inquiries || 0) + 1;
    writeDB('listings', listings);
    createNotification(Number(receiver_id), 'new_message',
      `New message from ${req.user.name} on "${listings[idx].title}"`,
      '/seller-dashboard.html', msg.id);
  }
  res.status(201).json(msg);
});

app.put('/api/messages/read', auth, (req, res) => {
  const messages = readDB('messages');
  messages.forEach(m => {
    if (m.listing_id === Number(req.body.listing_id) && m.receiver_id === req.user.id) m.read = true;
  });
  writeDB('messages', messages);
  res.json({ success: true });
});

// ── SAVED ─────────────────────────────────────────────────────
app.post('/api/saved/:id', auth, (req, res) => {
  const listing_id = Number(req.params.id);
  const saved = readDB('saved');
  if (!saved.find(s => s.user_id === req.user.id && s.listing_id === listing_id)) {
    saved.push({ user_id: req.user.id, listing_id, created_at: new Date().toISOString() });
    writeDB('saved', saved);
  }
  res.json({ saved: true });
});

app.delete('/api/saved/:id', auth, (req, res) => {
  const listing_id = Number(req.params.id);
  writeDB('saved', readDB('saved').filter(s => !(s.user_id === req.user.id && s.listing_id === listing_id)));
  res.json({ saved: false });
});

app.get('/api/saved', auth, (req, res) => {
  const saved    = readDB('saved').filter(s => s.user_id === req.user.id);
  const listings = readDB('listings');
  res.json(saved.map(s => listings.find(l => l.id === s.listing_id)).filter(Boolean));
});

// ── DASHBOARDS ────────────────────────────────────────────────
app.get('/api/seller/dashboard', auth, (req, res) => {
  const listings = readDB('listings').filter(l => l.seller_id === req.user.id);
  const messages = readDB('messages').filter(m => m.receiver_id === req.user.id);
  res.json({
    listings,
    stats: {
      total_listings: listings.length,
      active: listings.filter(l => l.status === 'active').length,
      total_views: listings.reduce((s,l) => s + (l.views||0), 0),
      total_inquiries: listings.reduce((s,l) => s + (l.inquiries||0), 0),
      unread_messages: messages.filter(m => !m.read).length,
    },
    recent_messages: messages.sort((a,b) => new Date(b.created_at)-new Date(a.created_at)).slice(0,5),
  });
});

app.get('/api/buyer/dashboard', auth, (req, res) => {
  const saved    = readDB('saved').filter(s => s.user_id === req.user.id);
  const listings = readDB('listings');
  const savedListings = saved.map(s => listings.find(l => l.id === s.listing_id)).filter(Boolean);
  const messages = readDB('messages').filter(m => m.sender_id === req.user.id || m.receiver_id === req.user.id);
  res.json({ saved_listings: savedListings,
    stats: { saved: savedListings.length, unread: messages.filter(m => m.receiver_id === req.user.id && !m.read).length } });
});

// ── NOTIFICATIONS ─────────────────────────────────────────────
function createNotification(userId, type, message, link, ref_id) {
  const notifs = readDB('notifications');
  notifs.push({ id: nextId(notifs), user_id: userId, type, message, link: link || '/',
    ref_id: ref_id || null, read: false, created_at: new Date().toISOString() });
  writeDB('notifications', notifs.slice(-2000));
}

app.get('/api/notifications', auth, (req, res) => {
  res.json(readDB('notifications').filter(n => n.user_id === req.user.id)
    .sort((a,b) => new Date(b.created_at)-new Date(a.created_at)).slice(0, 50));
});

app.put('/api/notifications/read-all', auth, (req, res) => {
  const notifs = readDB('notifications');
  notifs.forEach(n => { if (n.user_id === req.user.id) n.read = true; });
  writeDB('notifications', notifs);
  res.json({ success: true });
});

// ── INSPECTIONS ───────────────────────────────────────────────
app.get('/api/inspections', auth, (req, res) => {
  let insps = readDB('inspections');
  if (req.user.role !== 'admin')
    insps = insps.filter(i => i.buyer_id === req.user.id || i.seller_id === req.user.id);
  res.json(insps);
});

app.post('/api/inspections', auth, (req, res) => {
  const { listing_id, preferred_date, preferred_time, notes, inspector_type } = req.body;
  if (!listing_id || !preferred_date) return res.status(400).json({ error: 'listing_id and preferred_date required' });
  const listing = readDB('listings').find(l => l.id === Number(listing_id));
  if (!listing) return res.status(404).json({ error: 'Listing not found' });
  const insps = readDB('inspections');
  const fee = { basic: 500, standard: 1200, premium: 2500 }[inspector_type] || 1200;
  const insp = { id: nextId(insps), listing_id: Number(listing_id), listing_title: listing.title,
    listing_emoji: listing.emoji, listing_image: listing.images?.[0] || null,
    buyer_id: req.user.id, buyer_name: req.user.name,
    seller_id: listing.seller_id, seller_name: listing.seller_name, city: listing.city,
    preferred_date, preferred_time: preferred_time || 'Morning (9am–12pm)', notes: notes || '',
    inspector_type: inspector_type || 'standard', fee, status: 'pending', report: null,
    created_at: new Date().toISOString() };
  insps.push(insp);
  writeDB('inspections', insps);
  createNotification(listing.seller_id, 'inspection_requested',
    `Inspection requested for "${listing.title}" on ${preferred_date}`, '/seller-dashboard.html', insp.id);
  createNotification(req.user.id, 'inspection_booked',
    `Inspection for "${listing.title}" booked. We'll contact you within 24h.`, '/buyer-dashboard.html', insp.id);
  res.status(201).json(insp);
});

app.put('/api/inspections/:id/status', auth, (req, res) => {
  const insps = readDB('inspections');
  const idx = insps.findIndex(i => i.id === Number(req.params.id));
  if (idx === -1) return res.status(404).json({ error: 'Not found' });
  const isParty = insps[idx].buyer_id === req.user.id || insps[idx].seller_id === req.user.id;
  if (!isParty && req.user.role !== 'admin') return res.status(403).json({ error: 'Forbidden' });
  if (!['confirmed','completed','cancelled'].includes(req.body.status))
    return res.status(400).json({ error: 'Invalid status' });
  insps[idx].status = req.body.status;
  if (req.body.report)         insps[idx].report = req.body.report;
  if (req.body.confirmed_date) insps[idx].confirmed_date = req.body.confirmed_date;
  writeDB('inspections', insps);
  const msgs = {
    confirmed: `Inspection confirmed for "${insps[idx].listing_title}"`,
    completed: `Inspection report ready for "${insps[idx].listing_title}"`,
    cancelled: `Inspection for "${insps[idx].listing_title}" cancelled`,
  };
  createNotification(insps[idx].buyer_id, `inspection_${req.body.status}`, msgs[req.body.status], '/buyer-dashboard.html', insps[idx].id);
  res.json(insps[idx]);
});

// ── PAYMENTS (RAZORPAY ESCROW) ────────────────────────────────
app.post('/api/payment/create-order', auth, (req, res) => {
  const { listing_id, amount } = req.body;
  if (!listing_id || !amount) return res.status(400).json({ error: 'listing_id and amount required' });
  const listing = readDB('listings').find(l => l.id === Number(listing_id));
  if (!listing) return res.status(404).json({ error: 'Listing not found' });
  // Production: create a real Razorpay order server-side with the SDK.
  const orderId = 'order_' + crypto.randomBytes(10).toString('hex');
  const payments = readDB('payments');
  const payment = { id: nextId(payments), order_id: orderId, listing_id: Number(listing_id),
    listing_title: listing.title, listing_emoji: listing.emoji,
    listing_image: listing.images?.[0] || null,
    buyer_id: req.user.id, buyer_name: req.user.name,
    seller_id: listing.seller_id, seller_name: listing.seller_name,
    amount: Number(amount), currency: 'INR', status: 'created',
    razorpay_payment_id: null, created_at: new Date().toISOString() };
  payments.push(payment);
  writeDB('payments', payments);
  res.status(201).json({ order_id: orderId, amount: Number(amount) * 100, currency: 'INR',
    payment_db_id: payment.id, key_id: process.env.RAZORPAY_KEY_ID || 'rzp_test_REPLACE_ME' });
});

app.post('/api/payment/verify', auth, (req, res) => {
  const { order_id, razorpay_payment_id, razorpay_signature, payment_db_id } = req.body;
  const secret = process.env.RAZORPAY_KEY_SECRET || 'REPLACE_ME';
  const expectedSig = crypto.createHmac('sha256', secret)
    .update(`${order_id}|${razorpay_payment_id}`).digest('hex');
  const sigValid = razorpay_signature === expectedSig ||
    (process.env.RAZORPAY_KEY_ID || '').includes('test') || secret === 'REPLACE_ME';
  if (!sigValid) return res.status(400).json({ error: 'Payment verification failed' });
  const payments = readDB('payments');
  const pidx = payments.findIndex(p => p.id === Number(payment_db_id));
  if (pidx === -1) return res.status(404).json({ error: 'Payment not found' });
  payments[pidx].razorpay_payment_id = razorpay_payment_id;
  payments[pidx].razorpay_signature  = razorpay_signature;
  payments[pidx].status  = 'in_escrow';
  payments[pidx].paid_at = new Date().toISOString();
  writeDB('payments', payments);
  const listings = readDB('listings');
  const lidx = listings.findIndex(l => l.id === payments[pidx].listing_id);
  if (lidx !== -1) { listings[lidx].status = 'in_escrow'; writeDB('listings', listings); }
  createNotification(payments[pidx].seller_id, 'payment_in_escrow',
    `Payment of ₹${payments[pidx].amount.toLocaleString('en-IN')} for "${payments[pidx].listing_title}" is in escrow.`,
    '/seller-dashboard.html', payments[pidx].id);
  createNotification(req.user.id, 'payment_success',
    `Your payment for "${payments[pidx].listing_title}" is secured in escrow.`,
    '/buyer-dashboard.html', payments[pidx].id);
  res.json({ success: true, status: 'in_escrow', payment: payments[pidx] });
});

app.post('/api/payment/release', auth, (req, res) => {
  const payments = readDB('payments');
  const pidx = payments.findIndex(p => p.id === Number(req.body.payment_id));
  if (pidx === -1) return res.status(404).json({ error: 'Not found' });
  if (payments[pidx].buyer_id !== req.user.id) return res.status(403).json({ error: 'Forbidden' });
  payments[pidx].status = 'released';
  payments[pidx].released_at = new Date().toISOString();
  writeDB('payments', payments);
  const listings = readDB('listings');
  const lidx = listings.findIndex(l => l.id === payments[pidx].listing_id);
  if (lidx !== -1) {
    listings[lidx].status  = 'sold';
    listings[lidx].sold_at = new Date().toISOString();
    writeDB('listings', listings);
  }
  createNotification(payments[pidx].seller_id, 'payment_released',
    `₹${payments[pidx].amount.toLocaleString('en-IN')} for "${payments[pidx].listing_title}" released. Funds arrive within 2 working days.`,
    '/seller-dashboard.html', payments[pidx].id);
  res.json({ success: true, status: 'released' });
});

app.get('/api/payments', auth, (req, res) => {
  let pmts = readDB('payments');
  if (req.user.role !== 'admin')
    pmts = pmts.filter(p => p.buyer_id === req.user.id || p.seller_id === req.user.id);
  res.json(pmts.sort((a,b) => new Date(b.created_at)-new Date(a.created_at)));
});

// ── ADMIN ─────────────────────────────────────────────────────
app.get('/api/admin/stats', auth, adminOnly, (req, res) => {
  const users = readDB('users'), listings = readDB('listings');
  const payments = readDB('payments'), insps = readDB('inspections');
  const gmv    = payments.filter(p => p.status === 'released').reduce((s,p) => s+p.amount, 0);
  const escrow = payments.filter(p => p.status === 'in_escrow').reduce((s,p) => s+p.amount, 0);
  res.json({
    users:    { total: users.length, sellers: users.filter(u=>u.role==='seller').length, buyers: users.filter(u=>u.role==='buyer').length },
    listings: { total: listings.length, active: listings.filter(l=>l.status==='active').length,
                pending: listings.filter(l=>l.status==='pending').length,
                rejected: listings.filter(l=>l.status==='rejected').length,
                sold: listings.filter(l=>l.status==='sold').length, in_escrow: listings.filter(l=>l.status==='in_escrow').length },
    payments: { total: payments.length, total_gmv: gmv, escrow_held: escrow, commission: Math.round(gmv * 0.06) },
    inspections: { total: insps.length, pending: insps.filter(i=>i.status==='pending').length,
                   completed: insps.filter(i=>i.status==='completed').length },
  });
});

app.get('/api/admin/users', auth, adminOnly, (req, res) =>
  res.json(readDB('users').map(safeUser)));

app.put('/api/admin/users/:id', auth, adminOnly, (req, res) => {
  const users = readDB('users');
  const idx = users.findIndex(u => u.id === Number(req.params.id));
  if (idx === -1) return res.status(404).json({ error: 'Not found' });
  ['role','gst_verified','suspended'].forEach(k => { if (req.body[k] !== undefined) users[idx][k] = req.body[k]; });
  writeDB('users', users);
  res.json(safeUser(users[idx]));
});

app.get('/api/admin/listings', auth, adminOnly, (req, res) => res.json(readDB('listings')));

app.put('/api/admin/listings/:id', auth, adminOnly, (req, res) => {
  const listings = readDB('listings');
  const idx = listings.findIndex(l => l.id === Number(req.params.id));
  if (idx === -1) return res.status(404).json({ error: 'Not found' });
  ['status','featured','flagged','flagged_reason'].forEach(k => { if (req.body[k] !== undefined) listings[idx][k] = req.body[k]; });
  writeDB('listings', listings);
  res.json(listings[idx]);
});

app.get('/api/admin/payments', auth, adminOnly, (req, res) =>
  res.json(readDB('payments').sort((a,b) => new Date(b.created_at)-new Date(a.created_at))));

app.get('/api/admin/inspections', auth, adminOnly, (req, res) =>
  res.json(readDB('inspections').sort((a,b) => new Date(b.created_at)-new Date(a.created_at))));

app.post('/api/admin/seed-admin', (req, res) => {
  const users = readDB('users');
  if (users.find(u => u.role === 'admin')) return res.status(409).json({ error: 'Admin exists' });
  const admin = { id: nextId(users), name: 'Admin', email: 'admin@revvup.in', phone: '0000000000',
    business_name: 'REVVUP', city: 'Mumbai', role: 'admin',
    password_hash: hashPassword(req.body.password || 'admin@revvup2024'),
    gst_verified: true, created_at: new Date().toISOString() };
  users.push(admin);
  writeDB('users', users);
  res.status(201).json({ message: 'Admin created. Phone: 0000000000' });
});

// ── REVIEWS ───────────────────────────────────────────────────
function sellerRating(sellerId) {
  const rs = readDB('reviews').filter(r => r.seller_id === sellerId);
  if (!rs.length) return { avg: 0, count: 0 };
  return { avg: Math.round((rs.reduce((s,r) => s+r.rating, 0) / rs.length) * 10) / 10, count: rs.length };
}

app.get('/api/reviews', (req, res) => {
  const { seller_id, listing_id } = req.query;
  let rs = readDB('reviews');
  if (seller_id)  rs = rs.filter(r => r.seller_id === Number(seller_id));
  if (listing_id) rs = rs.filter(r => r.listing_id === Number(listing_id));
  res.json({ reviews: rs.sort((a,b) => new Date(b.created_at)-new Date(a.created_at)),
             summary: seller_id ? sellerRating(Number(seller_id)) : null });
});

app.post('/api/reviews', auth, (req, res) => {
  const { listing_id, rating, comment } = req.body;
  if (!listing_id || !rating) return res.status(400).json({ error: 'listing_id and rating required' });
  if (rating < 1 || rating > 5) return res.status(400).json({ error: 'Rating must be 1–5' });
  const listing = readDB('listings').find(l => l.id === Number(listing_id));
  if (!listing) return res.status(404).json({ error: 'Listing not found' });
  const reviews = readDB('reviews');
  if (reviews.find(r => r.listing_id === Number(listing_id) && r.buyer_id === req.user.id))
    return res.status(409).json({ error: 'You already reviewed this listing' });
  // Verified badge if this buyer actually completed a purchase
  const verified = readDB('payments').some(p =>
    p.listing_id === Number(listing_id) && p.buyer_id === req.user.id && p.status === 'released');
  const review = { id: nextId(reviews), listing_id: Number(listing_id), listing_title: listing.title,
    seller_id: listing.seller_id, buyer_id: req.user.id, buyer_name: req.user.name,
    rating: Number(rating), comment: comment || '', verified_purchase: verified,
    created_at: new Date().toISOString() };
  reviews.push(review);
  writeDB('reviews', reviews);
  createNotification(listing.seller_id, 'new_review',
    `${req.user.name} left a ${rating}★ review on "${listing.title}"`, '/seller-dashboard.html', review.id);
  res.status(201).json(review);
});

// ── OFFERS (price negotiation) ────────────────────────────────
app.get('/api/offers', auth, (req, res) => {
  res.json(readDB('offers')
    .filter(o => o.buyer_id === req.user.id || o.seller_id === req.user.id)
    .sort((a,b) => new Date(b.created_at)-new Date(a.created_at)));
});

app.post('/api/offers', auth, (req, res) => {
  const { listing_id, amount, message } = req.body;
  if (!listing_id || !amount) return res.status(400).json({ error: 'listing_id and amount required' });
  const listing = readDB('listings').find(l => l.id === Number(listing_id));
  if (!listing) return res.status(404).json({ error: 'Listing not found' });
  if (listing.seller_id === req.user.id) return res.status(400).json({ error: "You can't make an offer on your own listing" });
  const offers = readDB('offers');
  const offer = { id: nextId(offers), listing_id: Number(listing_id), listing_title: listing.title,
    listing_emoji: listing.emoji, listing_image: listing.images?.[0] || null,
    asking_price: listing.price, amount: Number(amount),
    buyer_id: req.user.id, buyer_name: req.user.name,
    seller_id: listing.seller_id, seller_name: listing.seller_name,
    message: message || '', status: 'pending', created_at: new Date().toISOString() };
  offers.push(offer);
  writeDB('offers', offers);
  createNotification(listing.seller_id, 'new_offer',
    `${req.user.name} offered ₹${Number(amount).toLocaleString('en-IN')} for "${listing.title}"`,
    '/seller-dashboard.html', offer.id);
  res.status(201).json(offer);
});

app.put('/api/offers/:id', auth, (req, res) => {
  const offers = readDB('offers');
  const idx = offers.findIndex(o => o.id === Number(req.params.id));
  if (idx === -1) return res.status(404).json({ error: 'Not found' });
  if (offers[idx].seller_id !== req.user.id) return res.status(403).json({ error: 'Only the seller can respond' });
  const { status, counter_amount } = req.body;
  if (!['accepted','rejected','countered'].includes(status))
    return res.status(400).json({ error: 'Invalid status' });
  offers[idx].status = status;
  if (status === 'countered' && counter_amount) offers[idx].counter_amount = Number(counter_amount);
  offers[idx].responded_at = new Date().toISOString();
  writeDB('offers', offers);
  const msgs = {
    accepted:  `Your offer of ₹${offers[idx].amount.toLocaleString('en-IN')} for "${offers[idx].listing_title}" was accepted! Complete payment to secure it.`,
    rejected:  `Your offer for "${offers[idx].listing_title}" was declined.`,
    countered: `Seller countered with ₹${Number(counter_amount||0).toLocaleString('en-IN')} for "${offers[idx].listing_title}"`,
  };
  createNotification(offers[idx].buyer_id, `offer_${status}`, msgs[status], '/buyer-dashboard.html', offers[idx].id);
  res.json(offers[idx]);
});

// ── REPORTS (flag a listing) ──────────────────────────────────
app.post('/api/reports', auth, (req, res) => {
  const { listing_id, reason, details } = req.body;
  if (!listing_id || !reason) return res.status(400).json({ error: 'listing_id and reason required' });
  const reports = readDB('reports');
  reports.push({ id: nextId(reports), listing_id: Number(listing_id), reason, details: details || '',
    reporter_id: req.user.id, reporter_name: req.user.name, status: 'open',
    created_at: new Date().toISOString() });
  writeDB('reports', reports);
  res.status(201).json({ success: true });
});

app.get('/api/admin/pending', auth, adminOnly, (req, res) => {
  res.json(readDB('listings')
    .filter(l => l.status === 'pending')
    .sort((a,b) => new Date(a.submitted_at||a.created_at) - new Date(b.submitted_at||b.created_at)));
});

app.put('/api/admin/listings/:id/moderate', auth, adminOnly, (req, res) => {
  const { action, reason } = req.body;
  if (!['approve','reject','request_changes'].includes(action))
    return res.status(400).json({ error: 'action must be approve, reject or request_changes' });
  const listings = readDB('listings');
  const idx = listings.findIndex(l => l.id === Number(req.params.id));
  if (idx === -1) return res.status(404).json({ error: 'Listing not found' });
  const l = listings[idx];

  if (action === 'approve') {
    l.status = 'active';
    l.approved_at = new Date().toISOString();
    l.approved_by = req.user.name;
    l.rejection_reason = null;
    createNotification(l.seller_id, 'listing_approved',
      `Your listing "${l.title}" is now live on REVVUP.`, `/listing.html?id=${l.id}`, l.id);
  } else if (action === 'reject') {
    l.status = 'rejected';
    l.rejected_at = new Date().toISOString();
    l.rejection_reason = reason || 'Did not meet listing guidelines';
    createNotification(l.seller_id, 'listing_rejected',
      `Your listing "${l.title}" was not approved: ${l.rejection_reason}`, '/seller-dashboard.html', l.id);
  } else {
    l.status = 'changes_requested';
    l.rejection_reason = reason || 'Please add more detail and clearer photos';
    createNotification(l.seller_id, 'listing_changes_requested',
      `Changes requested on "${l.title}": ${l.rejection_reason}`, '/seller-dashboard.html', l.id);
  }
  writeDB('listings', listings);
  res.json(l);
});

app.get('/api/admin/reports', auth, adminOnly, (req, res) =>
  res.json(readDB('reports').sort((a,b) => new Date(b.created_at)-new Date(a.created_at))));

// ── STATS (public, for homepage) ──────────────────────────────
app.get('/api/stats', (req, res) => {
  const listings = readDB('listings');
  const payments = readDB('payments');
  const gmv = payments.filter(p => p.status === 'released').reduce((s,p) => s+p.amount, 0);
  const cities = [...new Set(listings.filter(l => l.status==='active').map(l => l.city))];
  res.json({
    active_listings: listings.filter(l => l.status === 'active').length,
    total_value: listings.filter(l => l.status==='active').reduce((s,l) => s+l.price, 0),
    gmv, cities: cities.length,
    sellers: new Set(listings.map(l => l.seller_id)).size,
  });
});

// ── SELLER PUBLIC PROFILE ─────────────────────────────────────
app.get('/api/sellers/:id', (req, res) => {
  const seller = readDB('users').find(u => u.id === Number(req.params.id));
  if (!seller) return res.status(404).json({ error: 'Seller not found' });
  const listings = readDB('listings').filter(l => l.seller_id === seller.id && l.status === 'active');
  const sold = readDB('listings').filter(l => l.seller_id === seller.id && l.status === 'sold').length;
  res.json({ seller: safeUser(seller), listings, sold_count: sold, rating: sellerRating(seller.id) });
});

// ── PROFILE UPDATE ────────────────────────────────────────────
app.put('/api/auth/profile', auth, (req, res) => {
  const users = readDB('users');
  const idx = users.findIndex(u => u.id === req.user.id);
  ['name','email','business_name','city','gst_number','about'].forEach(k => {
    if (req.body[k] !== undefined) users[idx][k] = req.body[k];
  });
  if (req.body.password && req.body.password.length >= 6)
    users[idx].password_hash = hashPassword(req.body.password);
  writeDB('users', users);
  res.json(safeUser(users[idx]));
});

// ── HEALTH ────────────────────────────────────────────────────
app.get('/api/health', (req, res) =>
  res.json({ ok: true, db: store.getMode(), uptime: Math.round(process.uptime()) }));

// ── 404 ───────────────────────────────────────────────────────
app.use((req, res) => {
  if (req.path.startsWith('/api/')) return res.status(404).json({ error: 'Route not found' });
  res.status(404).sendFile(path.join(__dirname, 'public', '404.html'));
});

// ── SEED ──────────────────────────────────────────────────────
function seed() {
  if (readDB('users').length) return;
  const now = new Date().toISOString();
  writeDB('users', [
    { id:1, name:'Raj Mehta', business_name:'Mehta Foods Pvt. Ltd.', city:'Mumbai',
      email:'raj@mehtafoods.com', phone:'9876543210', role:'seller',
      password_hash:hashPassword('password123'), gst_verified:true,
      about:'Family-run restaurant group winding down two Mumbai outlets after 18 years.',
      created_at:'2026-05-02T10:00:00Z' },
    { id:2, name:'Sunita Rao', business_name:'FitLife Gyms', city:'Bangalore',
      email:'sunita@fitlife.com', phone:'9876543211', role:'seller',
      password_hash:hashPassword('password123'), gst_verified:true,
      about:'Fitness chain consolidating from 6 locations to 3. All equipment professionally maintained.',
      created_at:'2026-05-04T10:00:00Z' },
    { id:3, name:'Demo Buyer', business_name:'', city:'Delhi',
      email:'buyer@demo.com', phone:'9876543212', role:'buyer',
      password_hash:hashPassword('password123'), gst_verified:false,
      created_at:'2026-05-06T10:00:00Z' },
    { id:4, name:'Arjun Nair', business_name:'Cloudline Systems', city:'Hyderabad',
      email:'arjun@cloudline.in', phone:'9876543213', role:'seller',
      password_hash:hashPassword('password123'), gst_verified:true,
      about:'IT infrastructure firm liquidating datacenter hardware after a cloud migration.',
      created_at:'2026-05-08T10:00:00Z' },
    { id:5, name:'Priya Deshmukh', business_name:'WorkNest Coworking', city:'Chennai',
      email:'priya@worknest.co', phone:'9876543214', role:'seller',
      password_hash:hashPassword('password123'), gst_verified:true,
      about:'Coworking operator closing one Chennai location. Premium office furniture available.',
      created_at:'2026-05-11T10:00:00Z' },
    { id:6, name:'Vikram Shah', business_name:'Shah Textiles', city:'Surat',
      email:'vikram@shahtextiles.in', phone:'9876543215', role:'seller',
      password_hash:hashPassword('password123'), gst_verified:true,
      about:'Third-generation textile manufacturer downsizing operations in Surat.',
      created_at:'2026-05-14T10:00:00Z' },
    { id:7, name:'Meera Iyer', business_name:'Bloom Salon Group', city:'Mumbai',
      email:'meera@bloomsalon.in', phone:'9876543216', role:'seller',
      password_hash:hashPassword('password123'), gst_verified:true,
      about:'Salon chain restructuring. Selling premium imported salon furniture and equipment.',
      created_at:'2026-05-17T10:00:00Z' },
    { id:8, name:'Dr. Sanjay Kulkarni', business_name:'Aarogya Clinic', city:'Pune',
      email:'sanjay@aarogyaclinic.in', phone:'9876543217', role:'seller',
      password_hash:hashPassword('password123'), gst_verified:true,
      about:'Multi-speciality clinic upgrading diagnostic equipment.',
      created_at:'2026-05-20T10:00:00Z' },
    { id:9, name:'Kavya Reddy', business_name:'Spice Route Kitchens', city:'Bangalore',
      email:'kavya@spiceroute.in', phone:'9876543218', role:'buyer',
      password_hash:hashPassword('password123'), gst_verified:true,
      created_at:'2026-06-01T10:00:00Z' },
    { id:10, name:'Rohit Malhotra', business_name:'Iron Temple Fitness', city:'Delhi',
      email:'rohit@irontemple.in', phone:'9876543219', role:'buyer',
      password_hash:hashPassword('password123'), gst_verified:true,
      created_at:'2026-06-03T10:00:00Z' },
  ]);
  writeDB('listings', [
    { id:1, seller_id:1, seller_name:'Raj Mehta', seller_business:'Mehta Foods Pvt. Ltd.', seller_verified:true,
      title:'Rational SelfCookingCenter — 6-Grid Combi Oven', category:'Restaurant',
      description:'Excellent condition Rational combi oven, 2 years of use, full service history, original accessories and manual. Self-cleaning works perfectly. Reason for sale: restaurant closure.\n\n• 6-grid capacity  • Electric, 3-phase\n• SelfCooking Control  • HiDensityControl\n\nPickup from Andheri West, Mumbai.',
      price:220000, original_price:680000, condition_grade:'A', age_years:2, city:'Mumbai', status:'active',
      views:142, inquiries:8, created_at:'2026-06-15T10:00:00Z', emoji:'🍽️', images:[] },
    { id:2, seller_id:2, seller_name:'Sunita Rao', seller_business:'FitLife Gyms', seller_verified:true,
      title:'Precor EFX 885 Ellipticals — Set of 6 Units', category:'Gym',
      description:'Premium Precor commercial ellipticals, recently serviced. Moving to a smaller facility.\n\n• P80 console, 20 resistance levels  • CrossRamp 13–40°\n• OpenStride  • Bluetooth\n\nAll 6 units sold together. Transport within Bangalore possible.',
      price:480000, original_price:1440000, condition_grade:'A', age_years:1.5, city:'Bangalore', status:'active',
      views:89, inquiries:5, created_at:'2026-06-18T10:00:00Z', emoji:'💪', images:[] },
    { id:3, seller_id:1, seller_name:'Raj Mehta', seller_business:'Mehta Foods Pvt. Ltd.', seller_verified:true,
      title:'Haas VF-2 CNC Vertical Machining Center', category:'Manufacturing',
      description:'Well-maintained Haas VF-2 from a closed machine shop. 5 years, regular preventive maintenance, all original tooling.\n\n• 30"×16"×20" travel  • 8,100 RPM spindle\n• 24-tool ATC  • Coolant system operational\n\nInspection strongly recommended. Buyer arranges heavy transport.',
      price:1800000, original_price:5200000, condition_grade:'B', age_years:5, city:'Pune', status:'active',
      views:311, inquiries:14, created_at:'2026-06-10T10:00:00Z', emoji:'🏭', images:[] },
    { id:4, seller_id:4, seller_name:'Arjun Nair', seller_business:'Cloudline Systems', seller_verified:true,
      title:'Dell PowerEdge R740 Rack Servers — 3 Units', category:'IT',
      description:'Three Dell R740 servers, securely wiped and ready to deploy.\n\n• Dual Xeon Gold 6130  • 256GB DDR4\n• 8× 1.8TB SAS  • iDRAC9 Enterprise  • Redundant PSU\n\nPrice is for all 3 units. Located in Hyderabad.',
      price:360000, original_price:900000, condition_grade:'A', age_years:2, city:'Hyderabad', status:'active',
      views:204, inquiries:11, created_at:'2026-06-20T10:00:00Z', emoji:'💻', images:[] },
    { id:5, seller_id:1, seller_name:'Raj Mehta', seller_business:'Mehta Foods Pvt. Ltd.', seller_verified:true,
      title:'La Cimbali M100 Professional Espresso Machine', category:'Restaurant',
      description:'Three-group automatic espresso machine, recently descaled and serviced by an authorised technician.\n\n• 3 brewing groups  • 10L boiler  • Digital temperature control\n\nIncludes portafilters, steam wands and full accessory set.',
      price:85000, original_price:260000, condition_grade:'B', age_years:3, city:'Delhi', status:'active',
      views:76, inquiries:3, created_at:'2026-06-22T10:00:00Z', emoji:'☕', images:[] },
    { id:6, seller_id:5, seller_name:'Priya Deshmukh', seller_business:'WorkNest Coworking', seller_verified:true,
      title:'Herman Miller Aeron Chairs — Lot of 20', category:'Office',
      description:'Twenty Aeron chairs (Size B) from a closing co-working space. 12 units Grade B, 8 units Grade C. All fully functional with working tilt and lumbar.\n\nBulk price only — not sold individually. Self-collection from Chennai.',
      price:160000, original_price:800000, condition_grade:'C', age_years:4, city:'Chennai', status:'active',
      views:158, inquiries:7, created_at:'2026-06-12T10:00:00Z', emoji:'🪑', images:[] },
    { id:7, seller_id:2, seller_name:'Sunita Rao', seller_business:'FitLife Gyms', seller_verified:true,
      title:'Matrix S-Drive Performance Trainers — Set of 4', category:'Gym',
      description:'Four motorless curved treadmills, 18 months of light studio use.\n\n• 0–20% incline  • 700 lb capacity  • Tablet holder\n\nIdeal for a boutique studio or CrossFit box. Located in Mumbai.',
      price:320000, original_price:960000, condition_grade:'A', age_years:1.5, city:'Mumbai', status:'active',
      views:93, inquiries:6, created_at:'2026-06-25T10:00:00Z', emoji:'🏃', images:[] },
    { id:8, seller_id:1, seller_name:'Raj Mehta', seller_business:'Mehta Foods Pvt. Ltd.', seller_verified:true,
      title:'Blodgett Mark V Double Deck Pizza Oven', category:'Restaurant',
      description:'Commercial gas double-deck pizza oven in excellent condition after 2.5 years.\n\n• 2 independent chambers  • Max 600°F  • Twin stone decks\n\nInspection welcome. Located in Pune.',
      price:145000, original_price:420000, condition_grade:'A', age_years:2.5, city:'Pune', status:'active',
      views:67, inquiries:4, created_at:'2026-06-28T10:00:00Z', emoji:'🍕', images:[] },
    { id:9, seller_id:6, seller_name:'Vikram Shah', seller_business:'Shah Textiles', seller_verified:true,
      title:'Juki DDL-9000C Industrial Sewing Machines — 12 Units', category:'Manufacturing',
      description:'Twelve Juki direct-drive lockstitch machines from a garment unit that has downsized.\n\n• Automatic thread trimming  • Digital tension\n• Servo motors included  • Tables and stands included\n\nSold as a complete lot. Surat pickup.',
      price:420000, original_price:1260000, condition_grade:'B', age_years:3, city:'Surat', status:'active',
      views:187, inquiries:9, created_at:'2026-06-08T10:00:00Z', emoji:'🧵', images:[] },
    { id:10, seller_id:4, seller_name:'Arjun Nair', seller_business:'Cloudline Systems', seller_verified:true,
      title:'Cisco Catalyst 9300 Switches + Rack — Full Setup', category:'IT',
      description:'Complete network stack from an office relocation.\n\n• 4× Catalyst 9300 48-port  • 42U rack with PDU\n• Patch panels and cable management  • UPS included\n\nEverything tested and working. Bangalore.',
      price:275000, original_price:720000, condition_grade:'A', age_years:2, city:'Bangalore', status:'active',
      views:134, inquiries:8, created_at:'2026-06-16T10:00:00Z', emoji:'🌐', images:[] },
    { id:11, seller_id:7, seller_name:'Meera Iyer', seller_business:'Bloom Salon Group', seller_verified:true,
      title:'Takara Belmont Salon Chairs & Wash Units — 8 Piece Set', category:'Salon',
      description:'Premium Japanese salon furniture from a closed flagship location.\n\n• 6 styling chairs (hydraulic, tested)  • 2 backwash units with basins\n• Matching mirrors and trolleys\n\nExcellent leather condition. Mumbai.',
      price:195000, original_price:580000, condition_grade:'B', age_years:3, city:'Mumbai', status:'active',
      views:112, inquiries:6, created_at:'2026-06-19T10:00:00Z', emoji:'💇', images:[] },
    { id:12, seller_id:8, seller_name:'Dr. Sanjay Kulkarni', seller_business:'Aarogya Clinic', seller_verified:true,
      title:'Siemens Acuson X300 Ultrasound System', category:'Medical',
      description:'Diagnostic ultrasound from a clinic upgrade. AERB compliance documents available.\n\n• Convex, linear and cardiac probes  • DICOM ready\n• Recent calibration certificate\n\nBuyer must hold appropriate medical registration. Pune.',
      price:680000, original_price:2100000, condition_grade:'B', age_years:4, city:'Pune', status:'active',
      views:241, inquiries:12, created_at:'2026-06-05T10:00:00Z', emoji:'🩺', images:[] },
    { id:13, seller_id:5, seller_name:'Priya Deshmukh', seller_business:'WorkNest Coworking', seller_verified:true,
      title:'Complete Office Fit-Out — 40 Workstations', category:'Office',
      description:'Full office setup from a 4,000 sq ft space.\n\n• 40 workstations with partitions  • 6 meeting room chairs\n• 3 conference tables  • Storage cabinets and lockers\n\nEverything must go together. Chennai, immediate pickup.',
      price:340000, original_price:1150000, condition_grade:'B', age_years:3, city:'Chennai', status:'active',
      views:176, inquiries:10, created_at:'2026-06-14T10:00:00Z', emoji:'🏢', images:[] },
    { id:14, seller_id:2, seller_name:'Sunita Rao', seller_business:'FitLife Gyms', seller_verified:true,
      title:'Hammer Strength Plate-Loaded Machines — 10 Station Set', category:'Gym',
      description:'Complete strength circuit from a premium gym.\n\n• Chest press, shoulder press, lat pulldown, leg press\n• Row, curl, extension, calf raise, abductor, adductor\n• All pads recently reupholstered\n\nBangalore. Transport can be arranged.',
      price:550000, original_price:1650000, condition_grade:'A', age_years:2, city:'Bangalore', status:'active',
      views:203, inquiries:13, created_at:'2026-06-11T10:00:00Z', emoji:'🏋️', images:[] },
    { id:15, seller_id:6, seller_name:'Vikram Shah', seller_business:'Shah Textiles', seller_verified:true,
      title:'Bizerba Slicers & Commercial Kitchen Package', category:'Restaurant',
      description:'Kitchen equipment package from a deli that has closed.\n\n• 2× Bizerba meat slicers  • Double-door reach-in fridge\n• Prep tables, shelving  • Hobart mixer 20qt\n\nSurat. Everything working, sold as one lot.',
      price:128000, original_price:390000, condition_grade:'B', age_years:3.5, city:'Surat', status:'active',
      views:85, inquiries:5, created_at:'2026-06-24T10:00:00Z', emoji:'🔪', images:[] },
    { id:16, seller_id:7, seller_name:'Meera Iyer', seller_business:'Bloom Salon Group', seller_verified:true,
      title:'Commercial Laundry — Washer Extractor & Dryers', category:'Manufacturing',
      description:'Industrial laundry equipment from a closed unit.\n\n• IPSO 25kg washer extractor  • 2× 25kg tumble dryers\n• Flatwork ironer  • All 3-phase\n\nSuits hotels or laundry startups. Mumbai.',
      price:385000, original_price:1150000, condition_grade:'B', age_years:4, city:'Mumbai', status:'active',
      views:149, inquiries:8, created_at:'2026-06-09T10:00:00Z', emoji:'🧺', images:[] },
    { id:17, seller_id:9, seller_name:'Kavya Reddy', seller_business:'Spice Route Kitchens', seller_verified:true,
      title:'Force Traveller Food Truck — Fully Fitted Commercial Kitchen', category:'Food Truck',
      description:'Turnkey food truck built on a Force Traveller chassis, operated for 2 years before the owner moved to a fixed outlet. Everything is road-legal and kitchen-ready — start trading the day you buy it.\n\n• 2-burner commercial range + griddle plate\n• Deep fryer, 12L stainless steel\n• 190L undercounter refrigerator\n• 250L fresh water + 250L grey water tanks\n• 5 kVA silent generator (Honda, serviced)\n• Exhaust hood with grease filter\n• Serving window with roll-up shutter, LED menu board\n\nRC, fitness certificate, insurance and FSSAI-compliant fit-out documents all current. Bangalore. Transfer of RC assisted by seller.',
      price:1450000, original_price:2800000, condition_grade:'A', age_years:2, city:'Bangalore', status:'active',
      views:428, inquiries:23, created_at:'2026-07-02T10:00:00Z', emoji:'🚚', images:[] },
    { id:18, seller_id:1, seller_name:'Raj Mehta', seller_business:'Mehta Foods Pvt. Ltd.', seller_verified:true,
      title:'Tata Ace Mobile Chaat & Snack Van', category:'Food Truck',
      description:'Compact Tata Ace food van, ideal for chaat, momos, rolls or a beverage cart. Small footprint means it parks where bigger trucks cannot.\n\n• Stainless steel prep counter with sneeze guard\n• Twin gas burners with LPG cylinder cage\n• 60L cold storage box\n• Overhead awning and lighting\n• Branded vinyl wrap (removable)\n\nEngine recently serviced at 68,000 km. All papers clear. Mumbai — inspection welcome any weekday.',
      price:485000, original_price:920000, condition_grade:'B', age_years:4, city:'Mumbai', status:'active',
      views:312, inquiries:18, created_at:'2026-07-10T10:00:00Z', emoji:'🛺', images:[] },
    { id:19, seller_id:6, seller_name:'Vikram Shah', seller_business:'Shah Textiles', seller_verified:true,
      title:'Mahindra Bolero Refrigerated Van — 1.5 Ton Reefer', category:'Food Truck',
      description:'Insulated reefer van used for dairy and frozen distribution. Cold chain intact, unit holds -18°C reliably.\n\n• Thermo King refrigeration unit (serviced Mar 2026)\n• 1.5 ton payload, PUF insulated body\n• Temperature datalogger installed\n• Roll-up rear shutter, aluminium flooring\n\nSuits dairy, frozen foods, pharma or ice cream distribution. Surat. Fitness valid till 2028.',
      price:720000, original_price:1600000, condition_grade:'B', age_years:5, city:'Surat', status:'active',
      views:267, inquiries:15, created_at:'2026-07-06T10:00:00Z', emoji:'❄️', images:[] },
    { id:20, seller_id:9, seller_name:'Kavya Reddy', seller_business:'Spice Route Kitchens', seller_verified:true,
      title:'Coffee & Beverage Cart Van — Espresso Setup Included', category:'Food Truck',
      description:'Boutique mobile coffee van from a specialty coffee brand that has consolidated to two cafés.\n\n• La Marzocco Linea 2-group espresso machine\n• Mazzer grinder, knock box, tamping station\n• 3 kVA inverter + battery bank (silent operation)\n• Undercounter milk fridge\n• Fold-out serving counter, umbrella mount\n\nEverything works. Excellent for events, markets and corporate campuses. Bangalore.',
      price:895000, original_price:1750000, condition_grade:'A', age_years:2, city:'Bangalore', status:'active',
      views:389, inquiries:21, created_at:'2026-07-14T10:00:00Z', emoji:'☕', images:[] },
    { id:21, seller_id:2, seller_name:'Sunita Rao', seller_business:'FitLife Gyms', seller_verified:true,
      title:'Complete Free Weight Section — Dumbbells 2.5–50kg + Racks', category:'Gym',
      description:'Full commercial dumbbell set with storage. The backbone of any strength floor.\n\n• Rubber hex dumbbells, 2.5kg to 50kg in 2.5kg increments (20 pairs)\n• 2× three-tier commercial dumbbell racks\n• 4× adjustable flat/incline/decline benches\n• Total weight approx 1,050 kg\n\nRubber coating intact, no cracks. Bangalore. Buyer arranges transport — recommend a small truck.',
      price:385000, original_price:1050000, condition_grade:'A', age_years:2, city:'Bangalore', status:'active',
      views:294, inquiries:17, created_at:'2026-07-04T10:00:00Z', emoji:'🏋️', images:[] },
    { id:22, seller_id:10, seller_name:'Rohit Malhotra', seller_business:'Iron Temple Fitness', seller_verified:true,
      title:'Eleiko Olympic Weightlifting Platform Setup — 4 Stations', category:'Gym',
      description:'Competition-grade Olympic lifting setup from a powerlifting gym that has relocated.\n\n• 4× Eleiko competition bars (20kg men\'s, 15kg women\'s)\n• 4× wooden lifting platforms with rubber surrounds\n• 600kg of Eleiko calibrated bumper plates\n• 4× squat stands with safety spotter arms\n• Collars and jerk blocks included\n\nSerious equipment for a serious gym. Knurling sharp, bearings smooth. Delhi.',
      price:640000, original_price:1850000, condition_grade:'A', age_years:3, city:'Delhi', status:'active',
      views:356, inquiries:19, created_at:'2026-06-30T10:00:00Z', emoji:'🥇', images:[] },
    { id:23, seller_id:2, seller_name:'Sunita Rao', seller_business:'FitLife Gyms', seller_verified:true,
      title:'Concept2 RowErgs & SkiErgs — 8 Unit Cardio Package', category:'Gym',
      description:'The gold standard for functional cardio. From a closed CrossFit affiliate.\n\n• 6× Concept2 Model D RowErg with PM5 monitors\n• 2× Concept2 SkiErg with floor stands\n• All chains recently lubricated, monitors tested\n• Meter readings between 400k and 900k (well within service life)\n\nBangalore. Will separate rowers and skiergs if needed.',
      price:295000, original_price:780000, condition_grade:'B', age_years:4, city:'Bangalore', status:'active',
      views:241, inquiries:14, created_at:'2026-07-18T10:00:00Z', emoji:'🚣', images:[] },
    { id:24, seller_id:10, seller_name:'Rohit Malhotra', seller_business:'Iron Temple Fitness', seller_verified:true,
      title:'Functional Training Rig — 12-Station Modular Cage', category:'Gym',
      description:'Large modular training rig, the centrepiece of a functional training floor.\n\n• 12 stations: pull-up bars, dip stations, landmines, band pegs\n• 4 integrated squat racks with J-hooks and safeties\n• Storage for plates, bars, kettlebells and balls\n• Battle rope anchors and monkey bar bridge\n• Powder coating in good condition, minor scuffs\n\nDismantles into sections for transport. Delhi. Assembly guidance provided.',
      price:420000, original_price:1150000, condition_grade:'B', age_years:3, city:'Delhi', status:'active',
      views:278, inquiries:16, created_at:'2026-07-21T10:00:00Z', emoji:'🤸', images:[] },
    { id:25, seller_id:2, seller_name:'Sunita Rao', seller_business:'FitLife Gyms', seller_verified:true,
      title:'Boutique Studio Package — Spin Bikes, Mats & Sound System', category:'Gym',
      description:'Complete boutique studio in a box, from a group-fitness location that closed.\n\n• 15× Schwinn IC4 indoor cycles with performance monitors\n• 20 premium yoga mats, blocks and straps\n• Bose commercial ceiling sound system with mixer\n• Wall mirrors (6 panels) and RGB studio lighting\n• Reception desk and 12 lockers\n\nEverything needed to open a 20-person studio. Bangalore.',
      price:465000, original_price:1320000, condition_grade:'B', age_years:3, city:'Bangalore', status:'active',
      views:322, inquiries:20, created_at:'2026-07-25T10:00:00Z', emoji:'🚴', images:[] },
  ]);

  // Sold listings — give the platform a transaction history
  const listings = readDB('listings');
  listings.push(
    { id:101, seller_id:1, seller_name:'Raj Mehta', seller_business:'Mehta Foods Pvt. Ltd.', seller_verified:true,
      title:'Manitowoc Ice Machine — 500lb/day', category:'Restaurant',
      description:'Sold — commercial ice machine.', price:95000, original_price:280000,
      condition_grade:'A', age_years:2, city:'Mumbai', status:'sold', views:203, inquiries:12,
      created_at:'2026-05-12T10:00:00Z', sold_at:'2026-06-30T10:00:00Z', emoji:'🧊', images:[] },
    { id:102, seller_id:2, seller_name:'Sunita Rao', seller_business:'FitLife Gyms', seller_verified:true,
      title:'Life Fitness Treadmills — Set of 5', category:'Gym',
      description:'Sold — commercial treadmills.', price:295000, original_price:875000,
      condition_grade:'B', age_years:3, city:'Bangalore', status:'sold', views:318, inquiries:19,
      created_at:'2026-05-18T10:00:00Z', sold_at:'2026-07-08T10:00:00Z', emoji:'🏃', images:[] },
    { id:103, seller_id:4, seller_name:'Arjun Nair', seller_business:'Cloudline Systems', seller_verified:true,
      title:'HP ProLiant DL380 Servers — 6 Units', category:'IT',
      description:'Sold — enterprise servers.', price:410000, original_price:1180000,
      condition_grade:'A', age_years:2, city:'Hyderabad', status:'sold', views:277, inquiries:15,
      created_at:'2026-05-25T10:00:00Z', sold_at:'2026-07-15T10:00:00Z', emoji:'🖥️', images:[] },
  );
  writeDB('listings', listings);

  writeDB('reviews', [
    { id:1, listing_id:101, listing_title:'Manitowoc Ice Machine — 500lb/day', seller_id:1, buyer_id:9,
      buyer_name:'Kavya Reddy', rating:5, verified_purchase:true,
      comment:'Machine was exactly as described — Grade A was accurate. Raj arranged transport to Bangalore himself and it arrived without a scratch. Escrow made the whole thing feel safe.',
      created_at:'2026-07-02T10:00:00Z' },
    { id:2, listing_id:102, listing_title:'Life Fitness Treadmills — Set of 5', seller_id:2, buyer_id:10,
      buyer_name:'Rohit Malhotra', rating:5, verified_purchase:true,
      comment:'Booked the ₹1,200 inspection before paying — best money I spent. Report flagged one belt needing replacement, Sunita adjusted the price. Fair and professional throughout.',
      created_at:'2026-07-11T10:00:00Z' },
    { id:3, listing_id:103, listing_title:'HP ProLiant DL380 Servers — 6 Units', seller_id:4, buyer_id:9,
      buyer_name:'Kavya Reddy', rating:4, verified_purchase:true,
      comment:'Servers were clean and wiped properly, all six powered up first try. Took a few days longer to arrange logistics than expected, but Arjun kept me updated.',
      created_at:'2026-07-18T10:00:00Z' },
    { id:4, listing_id:1, listing_title:'Rational SelfCookingCenter — 6-Grid Combi Oven', seller_id:1, buyer_id:10,
      buyer_name:'Rohit Malhotra', rating:5, verified_purchase:false,
      comment:'Visited to inspect for a friend. Service records were complete and the seller was upfront about a minor door seal replacement. Rare to find this level of honesty.',
      created_at:'2026-07-22T10:00:00Z' },
  ]);

  writeDB('payments', [
    { id:1, order_id:'order_seed001', listing_id:101, listing_title:'Manitowoc Ice Machine — 500lb/day',
      listing_emoji:'🧊', buyer_id:9, buyer_name:'Kavya Reddy', seller_id:1, seller_name:'Raj Mehta',
      amount:100700, currency:'INR', status:'released', razorpay_payment_id:'pay_seed001',
      created_at:'2026-06-28T10:00:00Z', paid_at:'2026-06-28T10:05:00Z', released_at:'2026-06-30T10:00:00Z' },
    { id:2, order_id:'order_seed002', listing_id:102, listing_title:'Life Fitness Treadmills — Set of 5',
      listing_emoji:'🏃', buyer_id:10, buyer_name:'Rohit Malhotra', seller_id:2, seller_name:'Sunita Rao',
      amount:312700, currency:'INR', status:'released', razorpay_payment_id:'pay_seed002',
      created_at:'2026-07-05T10:00:00Z', paid_at:'2026-07-05T10:04:00Z', released_at:'2026-07-08T10:00:00Z' },
    { id:3, order_id:'order_seed003', listing_id:103, listing_title:'HP ProLiant DL380 Servers — 6 Units',
      listing_emoji:'🖥️', buyer_id:9, buyer_name:'Kavya Reddy', seller_id:4, seller_name:'Arjun Nair',
      amount:434600, currency:'INR', status:'released', razorpay_payment_id:'pay_seed003',
      created_at:'2026-07-12T10:00:00Z', paid_at:'2026-07-12T10:03:00Z', released_at:'2026-07-15T10:00:00Z' },
    { id:4, order_id:'order_seed004', listing_id:12, listing_title:'Siemens Acuson X300 Ultrasound System',
      listing_emoji:'🩺', buyer_id:10, buyer_name:'Rohit Malhotra', seller_id:8, seller_name:'Dr. Sanjay Kulkarni',
      amount:720800, currency:'INR', status:'in_escrow', razorpay_payment_id:'pay_seed004',
      created_at:'2026-07-28T10:00:00Z', paid_at:'2026-07-28T10:06:00Z' },
  ]);

  writeDB('inspections', [
    { id:1, listing_id:3, listing_title:'Haas VF-2 CNC Vertical Machining Center', listing_emoji:'🏭',
      buyer_id:9, buyer_name:'Kavya Reddy', seller_id:1, seller_name:'Raj Mehta', city:'Pune',
      preferred_date:'2026-08-06', preferred_time:'Morning (9am–12pm)', notes:'Please check spindle runout and ATC reliability.',
      inspector_type:'premium', fee:2500, status:'confirmed', confirmed_date:'2026-08-06',
      created_at:'2026-07-29T10:00:00Z' },
    { id:2, listing_id:14, listing_title:'Hammer Strength Plate-Loaded Machines — 10 Station Set',
      listing_emoji:'🏋️', buyer_id:10, buyer_name:'Rohit Malhotra', seller_id:2, seller_name:'Sunita Rao',
      city:'Bangalore', preferred_date:'2026-08-04', preferred_time:'Afternoon (12pm–3pm)', notes:'',
      inspector_type:'standard', fee:1200, status:'pending', created_at:'2026-07-31T10:00:00Z' },
    { id:3, listing_id:102, listing_title:'Life Fitness Treadmills — Set of 5', listing_emoji:'🏃',
      buyer_id:10, buyer_name:'Rohit Malhotra', seller_id:2, seller_name:'Sunita Rao', city:'Bangalore',
      preferred_date:'2026-07-03', preferred_time:'Morning (9am–12pm)', notes:'',
      inspector_type:'standard', fee:1200, status:'completed',
      report:'All 5 units powered on and ran through full speed range. Unit 3 belt showing wear — recommend replacement within 6 months (₹8,000 approx). Decks, consoles and safety stops functional. Overall Grade B confirmed.',
      created_at:'2026-06-30T10:00:00Z' },
  ]);

  writeDB('offers', [
    { id:1, listing_id:6, listing_title:'Herman Miller Aeron Chairs — Lot of 20', listing_emoji:'🪑',
      asking_price:160000, amount:135000, buyer_id:9, buyer_name:'Kavya Reddy',
      seller_id:5, seller_name:'Priya Deshmukh',
      message:'Would you consider 1.35L for the full lot? I can collect this week.',
      status:'pending', created_at:'2026-08-01T10:00:00Z' },
    { id:2, listing_id:9, listing_title:'Juki DDL-9000C Industrial Sewing Machines — 12 Units', listing_emoji:'🧵',
      asking_price:420000, amount:380000, buyer_id:10, buyer_name:'Rohit Malhotra',
      seller_id:6, seller_name:'Vikram Shah', message:'Serious buyer, payment ready via escrow.',
      status:'countered', counter_amount:400000,
      created_at:'2026-07-27T10:00:00Z', responded_at:'2026-07-28T10:00:00Z' },
  ]);

  // Pending listings — awaiting admin moderation
  const pend = readDB('listings');
  pend.push(
    { id:201, seller_id:6, seller_name:'Vikram Shah', seller_business:'Shah Textiles', seller_verified:true,
      title:'Lakshmi Ring Frame Spinning Machine — 480 Spindle', category:'Manufacturing',
      description:'Ring frame from a spinning unit that has downsized. 480 spindles, running condition, regular maintenance records available. Suits small to mid-size spinning operations.\n\n• 480 spindles  • Automatic doffing\n• Inverter drive  • Spare parts included\n\nSurat. Buyer arranges dismantling and transport.',
      price:1250000, original_price:3800000, condition_grade:'B', age_years:6, city:'Surat',
      status:'pending', views:0, inquiries:0, emoji:'🧶', images:[],
      created_at:'2026-08-02T09:20:00Z', submitted_at:'2026-08-02T09:20:00Z' },
    { id:202, seller_id:9, seller_name:'Kavya Reddy', seller_business:'Spice Route Kitchens', seller_verified:true,
      title:'Rapid Cook Oven + Cold Storage Package', category:'Restaurant',
      description:'Cloud kitchen shutting down one location. Merrychef rapid cook oven plus a walk-in cold room panel set.\n\n• Merrychef eikon e2s high-speed oven\n• 8×6 ft walk-in cold room panels with compressor\n• Stainless prep tables\n\nBangalore. Everything working when decommissioned last month.',
      price:395000, original_price:1100000, condition_grade:'A', age_years:2, city:'Bangalore',
      status:'pending', views:0, inquiries:0, emoji:'🔥', images:[],
      created_at:'2026-08-02T14:45:00Z', submitted_at:'2026-08-02T14:45:00Z' },
    { id:203, seller_id:5, seller_name:'Priya Deshmukh', seller_business:'WorkNest Coworking', seller_verified:true,
      title:'cheap chairs best price call me fast', category:'Office',
      description:'chairs for sale good condition contact me 98xxxxxx for best rate hurry',
      price:5000, original_price:null, condition_grade:'A', age_years:1, city:'Chennai',
      status:'pending', views:0, inquiries:0, emoji:'🪑', images:[],
      created_at:'2026-08-03T07:10:00Z', submitted_at:'2026-08-03T07:10:00Z' },
  );
  writeDB('listings', pend);

  ['messages','saved','notifications','sessions','reports'].forEach(c => writeDB(c, []));
  console.log('🌱 Seeded demo data');
}

// ── BOOT ──────────────────────────────────────────────────────
(async () => {
  await store.init();
  seed();
  app.listen(PORT, () => {
    console.log(`\n🚀 REVVUP v3 → http://localhost:${PORT}`);
    console.log(`   DB: ${store.getMode()}  ·  Uploads: ${UPLOAD_DIR}`);
    console.log(`   Seller demo: 9876543210 / password123`);
    console.log(`   Buyer demo:  9876543212 / password123\n`);
  });
})();
