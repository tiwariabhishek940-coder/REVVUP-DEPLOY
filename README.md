# REVVUP — India's Marketplace for Used Business Equipment

Production-ready prototype. Express + PostgreSQL + image uploads + escrow payments.

## Run locally
```bash
npm install
npm start        # http://localhost:3000
```
Zero config — uses JSON files locally, PostgreSQL when `DATABASE_URL` is set.

## Demo accounts
| Role | Phone | Password |
|------|-------|----------|
| Seller (Mehta Foods) | `9876543210` | `password123` |
| Seller (FitLife Gyms) | `9876543211` | `password123` |
| Buyer | `9876543212` | `password123` |
| Buyer (Kavya) | `9876543218` | `password123` |

Admin: create once via `POST /api/admin/seed-admin`, then log in with phone `0000000000`.

## What's in the prototype
**Pages** — Homepage, Browse (filters + sort + pagination), Listing detail (gallery, reviews, offers),
Seller storefront, Post listing wizard, Seller dashboard, Buyer dashboard, Admin panel,
Inspection booking, Escrow payment, Legal/FAQ, 404.

**Features**
- Auth with persistent sessions · role-based access (buyer / seller / admin)
- **Listing moderation**: every new listing enters a review queue as `pending` and is
  invisible to buyers until an admin approves it. Admins can approve, reject with a
  reason, or request changes; sellers see the status and reason on their dashboard and
  can edit to resubmit (which returns it to the queue). The queue runs automated checks
  and flags short descriptions, missing photos, off-platform contact details, unusually
  low prices and poor formatting.
- Listings: search, filter by category/city/grade/price, sort, pagination, real photo uploads
- Reviews & ratings with verified-purchase badges
- Offer negotiation: make offer → seller accepts / counters / declines → pay at agreed price
- Third-party inspections: 3 tiers, booking, status workflow, written reports
- Razorpay escrow: create order → HMAC verify → funds held → buyer releases → seller paid
- Notifications: in-app bell with unread counts across all events
- Admin: platform stats, GMV, listings/users/payments/inspections/reports management
- SEO: meta + OG tags, favicon, robots.txt, sitemap.xml

**Seeded demo data** — 16 active listings across 7 cities, 3 completed sales (₹8.5L GMV),
4 reviews, 3 inspections (incl. a completed report), 2 live offers, 1 payment in escrow.

## Deploy — Render + Neon (free, persistent)
1. **Neon** (neon.tech) → create project → copy the connection string.
2. **Render** (render.com) → New → Web Service → connect this repo.
   - Build: `npm install` · Start: `node server.js`
   - Env var: `DATABASE_URL` = your Neon string
3. Deploy. Data now survives every restart.

For persistent images add a disk (paid tier) or wire Cloudinary.

## Environment variables
| Var | Purpose |
|-----|---------|
| `DATABASE_URL` | Postgres connection (Neon / Railway / Supabase) |
| `UPLOAD_DIR` | Image directory (use a mounted volume in production) |
| `RAZORPAY_KEY_ID` / `RAZORPAY_KEY_SECRET` | Live payments |
| `PORT` | Auto-set by host |

## API
Auth `/api/auth/{register,login,me,profile}` · Listings `/api/listings` ·
Messages `/api/messages`, `/api/conversations` · Saved `/api/saved` ·
Reviews `/api/reviews` · Offers `/api/offers` · Inspections `/api/inspections` ·
Payments `/api/payment/{create-order,verify,release}` · Sellers `/api/sellers/:id` ·
Notifications `/api/notifications` · Admin `/api/admin/*` · Public `/api/stats`, `/api/health`
