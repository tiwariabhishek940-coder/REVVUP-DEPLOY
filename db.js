/**
 * REVVUP — Data Layer
 * PostgreSQL (Railway) with automatic JSON-file fallback for local dev.
 *
 * How it works:
 *  - All collections are loaded into an in-memory cache at boot.
 *  - readDB(name) is synchronous (reads from cache) — fast route handlers.
 *  - writeDB(name, data) updates the cache immediately, then persists
 *    asynchronously to Postgres (JSONB) or a JSON file.
 *  - Set DATABASE_URL (Railway auto-injects it when you add Postgres)
 *    and data survives every redeploy. No DATABASE_URL → JSON files.
 */

const fs   = require('fs');
const path = require('path');

const DB_DIR = process.env.DB_DIR || path.join(__dirname, 'db');
const COLLECTIONS = ['users','listings','messages','saved','notifications','inspections','payments','sessions','reviews','offers','reports'];

const cache = {};
let pgPool = null;
let mode   = 'json';

// ── JSON file helpers ─────────────────────────────────────────
function jsonFile(name) { return path.join(DB_DIR, `${name}.json`); }

function jsonRead(name) {
  try {
    if (!fs.existsSync(jsonFile(name))) return [];
    return JSON.parse(fs.readFileSync(jsonFile(name), 'utf8'));
  } catch { return []; }
}

function jsonWrite(name, data) {
  try { fs.writeFileSync(jsonFile(name), JSON.stringify(data, null, 2)); }
  catch (e) { console.error(`[DB] JSON write failed for ${name}:`, e.message); }
}

// ── Postgres helpers ──────────────────────────────────────────
async function pgInit() {
  const { Pool } = require('pg');
  pgPool = new Pool({
    connectionString: process.env.DATABASE_URL,
    ssl: process.env.DATABASE_URL.includes('localhost') ? false : { rejectUnauthorized: false },
  });
  await pgPool.query(`
    CREATE TABLE IF NOT EXISTS collections (
      name TEXT PRIMARY KEY,
      data JSONB NOT NULL DEFAULT '[]'::jsonb,
      updated_at TIMESTAMPTZ DEFAULT now()
    )`);
}

async function pgRead(name) {
  const r = await pgPool.query('SELECT data FROM collections WHERE name = $1', [name]);
  return r.rows.length ? r.rows[0].data : [];
}

let writeQueue = Promise.resolve();
function pgWrite(name, data) {
  // Serialise writes per-process so they land in order
  writeQueue = writeQueue.then(() =>
    pgPool.query(
      `INSERT INTO collections (name, data, updated_at) VALUES ($1, $2, now())
       ON CONFLICT (name) DO UPDATE SET data = $2, updated_at = now()`,
      [name, JSON.stringify(data)]
    )
  ).catch(e => console.error(`[DB] PG write failed for ${name}:`, e.message));
}

// ── Public API ────────────────────────────────────────────────
async function init() {
  if (process.env.DATABASE_URL) {
    try {
      await pgInit();
      mode = 'postgres';
      for (const c of COLLECTIONS) cache[c] = await pgRead(c);
      console.log('🐘 Data layer: PostgreSQL (persistent)');
      return;
    } catch (e) {
      console.error('[DB] Postgres unavailable, falling back to JSON:', e.message);
    }
  }
  if (!fs.existsSync(DB_DIR)) fs.mkdirSync(DB_DIR, { recursive: true });
  for (const c of COLLECTIONS) cache[c] = jsonRead(c);
  mode = 'json';
  console.log('📁 Data layer: JSON files (set DATABASE_URL for persistence)');
}

function readDB(name) {
  if (!(name in cache)) cache[name] = [];
  return cache[name];
}

function writeDB(name, data) {
  cache[name] = data;
  if (mode === 'postgres') pgWrite(name, data);
  else jsonWrite(name, data);
}

function nextId(arr) {
  return arr.length ? Math.max(...arr.map(x => x.id || 0)) + 1 : 1;
}

module.exports = { init, readDB, writeDB, nextId, getMode: () => mode };
