// shared.js — REVVUP shared utilities

const API = '';  // same origin

// ── AUTH ─────────────────────────────────────────────────────
const Auth = {
  getToken() { return localStorage.getItem('rv_token'); },
  getUser()  { try { return JSON.parse(localStorage.getItem('rv_user')); } catch { return null; } },
  setSession(token, user) {
    localStorage.setItem('rv_token', token);
    localStorage.setItem('rv_user', JSON.stringify(user));
  },
  clear() {
    localStorage.removeItem('rv_token');
    localStorage.removeItem('rv_user');
  },
  isLoggedIn() { return !!this.getToken(); },
  headers() {
    const h = { 'Content-Type': 'application/json' };
    if (this.getToken()) h['Authorization'] = 'Bearer ' + this.getToken();
    return h;
  }
};

// ── HTTP ──────────────────────────────────────────────────────
async function apiFetch(path, opts = {}) {
  const res = await fetch(API + path, {
    headers: Auth.headers(),
    ...opts,
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'Request failed');
  return data;
}

// ── TOAST ─────────────────────────────────────────────────────
function toast(msg, type = 'default', duration = 3000) {
  let container = document.querySelector('.toast-container');
  if (!container) {
    container = document.createElement('div');
    container.className = 'toast-container';
    document.body.appendChild(container);
  }
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  const icons = { success: '✓', error: '✕', default: 'ℹ' };
  el.innerHTML = `<span>${icons[type] || 'ℹ'}</span> ${msg}`;
  container.appendChild(el);
  setTimeout(() => { el.style.opacity = '0'; setTimeout(() => el.remove(), 300); }, duration);
}

// ── FORMAT ────────────────────────────────────────────────────
function fmtPrice(n) {
  if (!n) return '—';
  if (n >= 10000000) return '₹' + (n/10000000).toFixed(1) + ' Cr';
  if (n >= 100000)   return '₹' + (n/100000).toFixed(1) + ' L';
  if (n >= 1000)     return '₹' + (n/1000).toFixed(0) + 'K';
  return '₹' + n;
}

function fmtDate(str) {
  if (!str) return '';
  const d = new Date(str);
  return d.toLocaleDateString('en-IN', { day:'numeric', month:'short', year:'numeric' });
}

function timeAgo(str) {
  const diff = Date.now() - new Date(str).getTime();
  const m = Math.floor(diff / 60000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  const d = Math.floor(h / 24);
  if (d < 30) return `${d}d ago`;
  return fmtDate(str);
}

function gradeLabel(g) {
  const map = { A: 'Grade A — Excellent', B: 'Grade B — Good', C: 'Grade C — Fair' };
  return map[g] || g;
}

function gradeBadge(g) {
  return `<span class="grade grade-${g.toLowerCase()}">${gradeLabel(g)}</span>`;
}

// ── LISTING CARD ──────────────────────────────────────────────
function listingImageHTML(l, big) {
  if (l.images && l.images.length) {
    return `<img src="${l.images[0]}" alt="${(l.title||'').replace(/"/g,'&quot;')}" loading="lazy"/>`;
  }
  return `<span style="font-size:${big?68:52}px">${l.emoji||'📦'}</span>`;
}

function listingCardHTML(l) {
  const saved = getSaved().includes(l.id);
  return `
  <div class="listing-card" onclick="window.location='/listing.html?id=${l.id}'">
    <div class="listing-card-img">
      <div class="listing-card-img-overlay">
        ${gradeBadge(l.condition_grade)}
        <button class="save-btn ${saved?'saved':''}" onclick="event.stopPropagation();toggleSave(${l.id},this)" title="${saved?'Remove from wishlist':'Save'}">${saved?'♥':'♡'}</button>
      </div>
      ${listingImageHTML(l)}
    </div>
    <div class="listing-card-body">
      <div class="listing-cat">${l.category}</div>
      <div class="listing-title">${l.title}</div>
      <div class="listing-meta">
        <span>📍 ${l.city}</span>
        <span>🕐 ${l.age_years} yr${l.age_years!=1?'s':''} old</span>
        <span>👁 ${l.views||0} views</span>
      </div>
      <div class="listing-footer">
        <div>
          <div class="listing-price">${fmtPrice(l.price)}</div>
          ${l.original_price ? `<span class="listing-price-orig">Was ${fmtPrice(l.original_price)} new</span>` : ''}
        </div>
        <button class="btn btn-primary btn-sm" onclick="event.stopPropagation();window.location='/listing.html?id=${l.id}'">View →</button>
      </div>
    </div>
  </div>`;
}

// ── IMAGE UPLOAD ──────────────────────────────────────────────
async function uploadImages(fileList) {
  const fd = new FormData();
  [...fileList].slice(0, 6).forEach(f => fd.append('images', f));
  const res = await fetch('/api/upload', {
    method: 'POST',
    headers: { 'Authorization': 'Bearer ' + (Auth.getToken() || '') },
    body: fd,
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'Upload failed');
  return data.urls; // ['/uploads/img_....jpg', ...]
}

// ── SAVED (local cache) ───────────────────────────────────────
function getSaved() {
  try { return JSON.parse(localStorage.getItem('rv_saved') || '[]'); } catch { return []; }
}
function setSaved(arr) { localStorage.setItem('rv_saved', JSON.stringify(arr)); }

async function toggleSave(id, btn) {
  if (!Auth.isLoggedIn()) { openAuthModal(); return; }
  const saved = getSaved();
  const isSaved = saved.includes(id);
  try {
    if (isSaved) {
      await apiFetch(`/api/saved/${id}`, { method: 'DELETE' });
      setSaved(saved.filter(x => x !== id));
      btn.textContent = '♡'; btn.classList.remove('saved');
      toast('Removed from wishlist');
    } else {
      await apiFetch(`/api/saved/${id}`, { method: 'POST' });
      setSaved([...saved, id]);
      btn.textContent = '♥'; btn.classList.add('saved');
      toast('Saved to wishlist', 'success');
    }
  } catch { toast('Please log in first', 'error'); }
}

// ── NAVBAR BUILDER ────────────────────────────────────────────
function buildNavbar(activePage = '') {
  const user = Auth.getUser();
  const dashLink = user?.role === 'seller'
    ? `<a href="/seller-dashboard.html">Dashboard</a>`
    : `<a href="/buyer-dashboard.html">Dashboard</a>`;

  const nav = document.getElementById('main-nav');
  if (!nav) return;
  nav.innerHTML = `
  <div class="navbar-inner">
    <a href="/" class="nav-logo">
      <div class="nav-logo-icon">⚡</div>
      REVV<span>UP</span>
    </a>
    <ul class="nav-links">
      <li><a href="/browse.html" ${activePage==='browse'?'class="active"':''}>Browse</a></li>
      <li><a href="/#how-it-works">How It Works</a></li>
      <li><a href="/#categories">Categories</a></li>
      <li><a href="/#pricing">Pricing</a></li>
    </ul>
    <div class="nav-right">
      ${user ? `
        <div style="position:relative">
          <button id="notifBell" onclick="toggleNotifPanel()" style="width:36px;height:36px;border-radius:50%;background:var(--bg);border:1.5px solid var(--border);display:flex;align-items:center;justify-content:center;cursor:pointer;font-size:16px;transition:all .15s;position:relative" title="Notifications">
            🔔
            <span id="notifCount" style="display:none;position:absolute;top:-4px;right:-4px;background:#EF4444;color:white;border-radius:50%;width:18px;height:18px;font-size:10px;font-weight:700;display:none;align-items:center;justify-content:center;font-family:'Inter',sans-serif"></span>
          </button>
          <div id="notifPanel" style="display:none;position:absolute;top:calc(100% + 8px);right:0;width:320px;background:white;border:1px solid var(--border);border-radius:12px;box-shadow:var(--shadow-lg);z-index:2000;overflow:hidden">
            <div style="padding:12px 16px;border-bottom:1px solid var(--border);display:flex;justify-content:space-between;align-items:center">
              <span style="font-weight:700;font-size:14px">Notifications</span>
              <button onclick="markAllNotifRead()" style="font-size:12px;color:var(--primary);background:none;border:none;cursor:pointer;font-weight:600">Mark all read</button>
            </div>
            <div id="notifDropList" style="max-height:320px;overflow-y:auto">
              <div style="text-align:center;padding:24px;color:var(--muted);font-size:13px">Loading...</div>
            </div>
            <div style="padding:10px 16px;border-top:1px solid var(--border);text-align:center">
              <a href="/admin.html" style="font-size:12px;color:var(--primary);font-weight:600">View All →</a>
            </div>
          </div>
        </div>
        <div class="nav-user" onclick="toggleUserMenu(this)">
          <div class="nav-avatar">${user.name.charAt(0)}</div>
          <span>${user.name.split(' ')[0]}</span> ▾
        </div>
        <div class="user-dropdown card" id="userDropdown" style="display:none;position:absolute;top:calc(var(--nav-h) + 4px);right:5%;min-width:200px;z-index:2000;">
          <div style="padding:12px 16px;border-bottom:1px solid var(--border);">
            <div style="font-weight:700;font-size:14px;">${user.name}</div>
            <div style="font-size:12px;color:var(--muted)">${user.role}</div>
          </div>
          <div style="padding:8px;">
            <a href="${user.role==='seller'?'/seller-dashboard.html':user.role==='admin'?'/admin.html':'/buyer-dashboard.html'}" style="display:block;padding:8px 10px;font-size:14px;border-radius:6px;" onmouseover="this.style.background='var(--bg)'" onmouseout="this.style.background=''">📊 Dashboard</a>
            ${user.role==='seller' ? `<a href="/post-listing.html" style="display:block;padding:8px 10px;font-size:14px;border-radius:6px;" onmouseover="this.style.background='var(--bg)'" onmouseout="this.style.background=''">➕ Post Listing</a>` : ''}
            ${user.role==='admin' ? `<a href="/admin.html" style="display:block;padding:8px 10px;font-size:14px;border-radius:6px;color:var(--primary)" onmouseover="this.style.background='var(--bg)'" onmouseout="this.style.background=''">🛡 Admin Panel</a>` : ''}
            <hr style="margin:6px 0;border:none;border-top:1px solid var(--border)">
            <a onclick="logout()" href="#" style="display:block;padding:8px 10px;font-size:14px;color:var(--danger);border-radius:6px;" onmouseover="this.style.background='var(--bg)'" onmouseout="this.style.background=''">↩ Log Out</a>
          </div>
        </div>
      ` : `
        <button class="btn btn-ghost btn-sm" onclick="openAuthModal('login')">Log In</button>
        <button class="btn btn-primary btn-sm" onclick="openAuthModal('signup')">List Equipment</button>
      `}
      <button class="nav-menu-toggle" onclick="toggleMobileNav()">☰</button>
    </div>
  </div>`;
  document.addEventListener('click', e => {
    const dd = document.getElementById('userDropdown');
    if (dd && !dd.parentElement.contains(e.target)) dd.style.display = 'none';
  });
}

function toggleUserMenu(btn) {
  const dd = document.getElementById('userDropdown');
  if (!dd) return;
  dd.style.display = dd.style.display === 'none' ? 'block' : 'none';
}

function toggleMobileNav() {
  let m = document.getElementById('mobileNav');
  if (!m) {
    m = document.createElement('div');
    m.id = 'mobileNav';
    m.style.cssText = 'position:fixed;inset:0;background:var(--white);z-index:1500;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:24px;';
    const user = Auth.getUser();
    m.innerHTML = `
      <button onclick="document.getElementById('mobileNav').remove()" style="position:absolute;top:20px;right:5%;font-size:24px;background:none;border:none;cursor:pointer">✕</button>
      <a href="/" style="font-family:Outfit,sans-serif;font-size:24px;font-weight:700" onclick="m.remove()">Home</a>
      <a href="/#categories" style="font-family:Outfit,sans-serif;font-size:24px;font-weight:700">Categories</a>
      <a href="/#listings" style="font-family:Outfit,sans-serif;font-size:24px;font-weight:700">Browse</a>
      ${user ? `
        <a href="${user.role==='seller'?'/seller-dashboard.html':'/buyer-dashboard.html'}" style="font-family:Outfit,sans-serif;font-size:24px;font-weight:700">Dashboard</a>
        <button class="btn btn-danger" onclick="logout()">Log Out</button>
      ` : `
        <button class="btn btn-primary btn-lg" onclick="openAuthModal('signup')">Get Started</button>
        <button class="btn btn-ghost btn-lg" onclick="openAuthModal('login')">Log In</button>
      `}`;
    document.body.appendChild(m);
  } else { m.remove(); }
}

function logout() {
  Auth.clear();
  toast('Logged out', 'success');
  setTimeout(() => window.location = '/', 800);
}

// ── AUTH MODAL ────────────────────────────────────────────────
function openAuthModal(tab = 'signup') {
  let m = document.getElementById('authModal');
  if (!m) {
    m = document.createElement('div');
    m.id = 'authModal';
    m.className = 'modal-backdrop open';
    m.innerHTML = `
    <div class="modal-box">
      <div class="modal-header">
        <h2 id="authModalTitle">Join REVVUP</h2>
        <button class="modal-close-btn" onclick="document.getElementById('authModal').remove()">✕</button>
      </div>
      <div class="modal-body">
        <div class="tab-nav" id="authTabs">
          <button class="tab-btn" onclick="switchAuthTab('signup')" id="tabSignup">Sign Up</button>
          <button class="tab-btn" onclick="switchAuthTab('login')" id="tabLogin">Log In</button>
        </div>
        <div id="authForm"></div>
      </div>
    </div>`;
    document.body.appendChild(m);
    m.addEventListener('click', e => { if (e.target === m) m.remove(); });
  }
  switchAuthTab(tab);
}

function switchAuthTab(tab) {
  document.getElementById('tabSignup').classList.toggle('active', tab === 'signup');
  document.getElementById('tabLogin').classList.toggle('active', tab === 'login');
  const form = document.getElementById('authForm');
  if (tab === 'signup') {
    form.innerHTML = `
      <div class="grid-2">
        <div class="form-group"><label class="form-label">Full Name</label><input class="form-input" id="su_name" placeholder="Raj Mehta"/></div>
        <div class="form-group"><label class="form-label">Mobile</label><input class="form-input" id="su_phone" placeholder="9876543210"/></div>
      </div>
      <div class="form-group"><label class="form-label">Business Name (if seller)</label><input class="form-input" id="su_biz" placeholder="Mehta Foods Pvt. Ltd."/></div>
      <div class="grid-2">
        <div class="form-group"><label class="form-label">City</label><input class="form-input" id="su_city" placeholder="Mumbai"/></div>
        <div class="form-group"><label class="form-label">I want to</label>
          <select class="form-select" id="su_role">
            <option value="buyer">Buy Equipment</option>
            <option value="seller">Sell Equipment</option>
          </select>
        </div>
      </div>
      <div class="form-group"><label class="form-label">Password</label><input class="form-input" type="password" id="su_pwd" placeholder="Min. 6 characters"/></div>
      <button class="btn btn-primary btn-block btn-lg" onclick="doSignup()">Create Free Account →</button>
      <p style="text-align:center;font-size:13px;margin-top:12px;color:var(--muted)">Already have an account? <a onclick="switchAuthTab('login')" href="#" style="color:var(--primary);font-weight:600">Log in</a></p>`;
  } else {
    form.innerHTML = `
      <div class="form-group"><label class="form-label">Mobile Number</label><input class="form-input" id="li_phone" placeholder="9876543210"/></div>
      <div class="form-group"><label class="form-label">Password</label><input class="form-input" type="password" id="li_pwd" placeholder="Your password"/></div>
      <button class="btn btn-primary btn-block btn-lg" onclick="doLogin()">Log In →</button>
      <p style="text-align:center;font-size:13px;margin-top:12px;color:var(--muted)">New here? <a onclick="switchAuthTab('signup')" href="#" style="color:var(--primary);font-weight:600">Create account</a></p>
      <p style="text-align:center;font-size:12px;margin-top:8px;color:var(--muted)">Demo: <b>9876543210</b> / <b>password123</b></p>`;
  }
}

async function doSignup() {
  const name  = document.getElementById('su_name').value.trim();
  const phone = document.getElementById('su_phone').value.trim();
  const biz   = document.getElementById('su_biz').value.trim();
  const city  = document.getElementById('su_city').value.trim();
  const role  = document.getElementById('su_role').value;
  const pwd   = document.getElementById('su_pwd').value;
  if (!name || !phone || !pwd) { toast('Name, mobile and password required', 'error'); return; }
  try {
    const r = await apiFetch('/api/auth/register', { method:'POST', body:{ name, phone, business_name:biz, city, role, password:pwd } });
    Auth.setSession(r.token, r.user);
    toast(`Welcome, ${r.user.name}!`, 'success');
    document.getElementById('authModal')?.remove();
    setTimeout(() => window.location = r.user.role === 'seller' ? '/seller-dashboard.html' : '/buyer-dashboard.html', 800);
  } catch(e) { toast(e.message, 'error'); }
}

async function doLogin() {
  const phone = document.getElementById('li_phone').value.trim();
  const pwd   = document.getElementById('li_pwd').value;
  if (!phone || !pwd) { toast('Enter mobile and password', 'error'); return; }
  try {
    const r = await apiFetch('/api/auth/login', { method:'POST', body:{ phone, password:pwd } });
    Auth.setSession(r.token, r.user);
    toast(`Welcome back, ${r.user.name}!`, 'success');
    document.getElementById('authModal')?.remove();
    setTimeout(() => window.location = r.user.role === 'seller' ? '/seller-dashboard.html' : '/buyer-dashboard.html', 600);
  } catch(e) { toast(e.message, 'error'); }
}

// ── NOTIFICATIONS ─────────────────────────────────────────────
async function loadNotifBell() {
  if (!Auth.isLoggedIn()) return;
  try {
    const notifs = await apiFetch('/api/notifications');
    const unread = notifs.filter(n => !n.read).length;
    const count  = document.getElementById('notifCount');
    if (count) {
      count.textContent = unread > 9 ? '9+' : unread;
      count.style.display = unread > 0 ? 'flex' : 'none';
    }
    // Populate dropdown
    const list = document.getElementById('notifDropList');
    if (list) {
      const recent = notifs.slice(0, 8);
      list.innerHTML = recent.length
        ? recent.map(n => `
          <a href="${n.link||'#'}" style="display:flex;align-items:flex-start;gap:10px;padding:12px 16px;border-bottom:1px solid var(--border);text-decoration:none;background:${n.read?'white':'#F8FAFF'};transition:background .15s" onmouseover="this.style.background='var(--bg)'" onmouseout="this.style.background='${n.read?'white':'#F8FAFF'}'">
            <div style="width:8px;height:8px;border-radius:50%;background:${n.read?'#CBD5E1':'#3B82F6'};flex-shrink:0;margin-top:5px"></div>
            <div>
              <div style="font-size:13px;color:var(--text);line-height:1.5;margin-bottom:2px">${n.message}</div>
              <div style="font-size:11px;color:var(--muted)">${timeAgo(n.created_at)}</div>
            </div>
          </a>`).join('')
        : '<div style="text-align:center;padding:24px;color:var(--muted);font-size:13px">No notifications yet</div>';
    }
  } catch(e) { /* silent fail */ }
}

function toggleNotifPanel() {
  const panel = document.getElementById('notifPanel');
  if (!panel) return;
  panel.style.display = panel.style.display === 'none' ? 'block' : 'none';
}

async function markAllNotifRead() {
  try {
    await apiFetch('/api/notifications/read-all', { method: 'PUT' });
    const count = document.getElementById('notifCount');
    if (count) count.style.display = 'none';
    loadNotifBell();
    toast('All notifications marked read');
  } catch(e) { /* silent */ }
}


function initReveal() {
  const obs = new IntersectionObserver(entries => {
    entries.forEach(e => { if (e.isIntersecting) { e.target.classList.add('visible'); obs.unobserve(e.target); } });
  }, { threshold: 0.1 });
  document.querySelectorAll('.reveal').forEach(el => obs.observe(el));
}

// ── FOOTER ────────────────────────────────────────────────────
function buildFooter() {
  const f = document.getElementById('main-footer');
  if (!f) return;
  f.innerHTML = `
  <div class="footer-inner">
    <div class="footer-grid">
      <div class="footer-brand">
        <a href="/" class="nav-logo" style="color:white">
          <div class="nav-logo-icon">⚡</div> REVV<span style="color:#60A5FA">UP</span>
        </a>
        <p>India's most trusted marketplace for buying and selling used business equipment.</p>
      </div>
      <div class="footer-col"><h4>Marketplace</h4><ul>
        <li><a href="/#listings">Browse Equipment</a></li>
        <li><a href="/post-listing.html">Sell Equipment</a></li>
        <li><a href="/#pricing">Pricing</a></li>
      </ul></div>
      <div class="footer-col"><h4>Categories</h4><ul>
        <li><a href="/#categories">Restaurant</a></li>
        <li><a href="/#categories">Gym & Fitness</a></li>
        <li><a href="/#categories">Manufacturing</a></li>
        <li><a href="/#categories">IT & Tech</a></li>
      </ul></div>
      <div class="footer-col"><h4>Company</h4><ul>
        <li><a href="/#how-it-works">How It Works</a></li>
        <li><a href="#">About Us</a></li>
        <li><a href="#">Contact</a></li>
      </ul></div>
    </div>
    <div class="footer-bottom">
      <span>© ${new Date().getFullYear()} REVVUP Technologies Pvt. Ltd.</span>
      <div class="footer-links">
        <a href="/legal.html#privacy">Privacy</a>
        <a href="/legal.html#terms">Terms</a>
        <a href="/legal.html#support">Support</a>
      </div>
    </div>
  </div>`;
}

// ── INIT ──────────────────────────────────────────────────────
document.addEventListener('DOMContentLoaded', () => {
  buildNavbar();
  buildFooter();
  initReveal();
  // Load notification count after navbar renders
  setTimeout(loadNotifBell, 200);
  // Close notification panel on outside click
  document.addEventListener('click', e => {
    const panel = document.getElementById('notifPanel');
    const bell  = document.getElementById('notifBell');
    if (panel && bell && !panel.contains(e.target) && !bell.contains(e.target)) {
      panel.style.display = 'none';
    }
  });
});
