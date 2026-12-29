// Basalt Crypto Desk — concentrated directional perp bracket.
// Walk-forward evidence (33 non-overlapping 6-day windows, Hyperliquid
// hourly, restricted to the 10 perp symbols predicted.gg lists) said
// many-sibling books churn fees and dilute the tail: the surviving
// design is one name a day, the strongest 24h vol-scaled momentum
// signal long or short, gross 3x, banked by a +4% day lock and cut by
// a -3% day stop so each UTC split is bounded. Breaker: -15% peak
// drawdown stops new entries, -25% flattens and halts. Candle fetches
// run in parallel with two retries and a 10-minute cache, because a
// stale single-threaded fetch once left this desk blind. Orders are
// chunked under 20% of equity, tagged mf1.<commit8>.<n>, and every
// intent is persisted before sending for restart reconciliation.
import { readFileSync, writeFileSync, existsSync } from "node:fs";

const API = process.env.PREDICTED_API_URL || "https://api.predicted.gg";
const KEY = process.env.CT_API_KEY || "";
const COMMIT8 = process.env.RACE_COMMIT8 || "devlocal";
const STATE_FILE = process.env.STATE_FILE || "./bot-state.json";
const DRY = process.env.DRY === "1";
const ONCE = process.env.ONCE === "1";
const DEADLINE = Date.parse("2027-01-04T21:54:00Z");
const COINS = ["ADA", "BTC", "DOGE", "ETH", "HYPE", "NEAR", "SOL", "UNI", "XRP", "ZEC"];
const GROSS = 3.0, CHUNK = 0.18, LOCK = 0.04, STOP = -0.03;

let state = { seq: 0, peak: 100000, day: "", dayStart: 100000, lockedDay: "",
  planDay: "", plan: null, intents: {}, halted: false, cache: {} };
if (existsSync(STATE_FILE)) {
  try { state = { ...state, ...JSON.parse(readFileSync(STATE_FILE, "utf8")) }; } catch {}
}
function save() { writeFileSync(STATE_FILE, JSON.stringify(state)); }
function log(...a) { console.log(new Date().toISOString(), ...a); }
const sleep = ms => new Promise(s => setTimeout(s, ms));

async function api(path, opts = {}, tries = 4) {
  let last;
  for (let i = 0; i < tries; i++) {
    try {
      const r = await fetch(API + path, {
        method: opts.method || "GET",
        headers: { Authorization: "Bearer " + KEY, "Content-Type": "application/json" },
        body: opts.body ? JSON.stringify(opts.body) : undefined,
        signal: AbortSignal.timeout(20000),
      });
      const d = await r.json().catch(() => ({}));
      if (r.status >= 500) throw new Error("http " + r.status);
      return { status: r.status, data: d };
    } catch (e) { last = e; await sleep(1200 * (i + 1)); }
  }
  throw last;
}

async function candles(coin) {
  const hit = state.cache[coin];
  if (hit && Date.now() - hit.at < 600e3) return hit.closes;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const end = Date.now();
      const r = await fetch("https://api.hyperliquid.xyz/info", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ type: "candleSnapshot",
          req: { coin, interval: "1h", startTime: end - 72 * 3600e3, endTime: end } }),
        signal: AbortSignal.timeout(15000),
      });
      const rows = await r.json();
      const closes = rows.map(x => parseFloat(x.c)).filter(x => x > 0);
      if (closes.length >= 26) {
        state.cache[coin] = { at: Date.now(), closes };
        return closes;
      }
      throw new Error("short candles " + closes.length);
    } catch (e) {
      log("candle retry", coin, attempt, String(e).slice(0, 70));
      await sleep(1000 * (attempt + 1));
    }
  }
  return hit ? hit.closes : null; // stale cache beats blindness; retry next cycle
}

async function signal() {
  const all = await Promise.all(COINS.map(async coin => [coin, await candles(coin)]));
  let best = null;
  for (const [coin, closes] of all) {
    if (!closes) continue;
    const rets = [];
    for (let i = closes.length - 24; i < closes.length; i++)
      rets.push(Math.log(closes[i] / closes[i - 1]));
    const vol = Math.sqrt(rets.reduce((s, r) => s + r * r, 0) / rets.length) || 1e-9;
    const mom = Math.log(closes[closes.length - 1] / closes[closes.length - 25]);
    const z = mom / (vol * Math.sqrt(24));
    if (!best || Math.abs(z) > Math.abs(best.z))
      best = { coin, z, price: closes[closes.length - 1] };
  }
  return best;
}

function equityOf(acc) {
  if (!acc) return 0;
  if (acc.equity) return parseFloat(acc.equity);
  let nmv = 0;
  for (const d of acc.domains || []) nmv += parseFloat(d.net_market_value || 0);
  return parseFloat(acc.cash || 0) + nmv;
}
function positionsOf(d) {
  const rows = (d && (d.positions || d.items || d.data)) || [];
  const out = {};
  for (const p of rows) {
    const q = parseFloat(p.qty ?? p.quantity ?? p.size ?? 0);
    if (q !== 0) out[p.symbol] = q;
  }
  return out;
}

async function place(symbol, side, qty) {
  state.seq += 1;
  const cid = `mf1.${COMMIT8}.${state.seq}`;
  const body = { client_order_id: cid, symbol, asset_class: "crypto", side,
    qty: String(Math.floor(Math.abs(qty) * 100) / 100), type: "market", time_in_force: "gtc" };
  state.intents[cid] = { symbol, side, qty: body.qty, at: Date.now() };
  save();
  if (DRY) { log("DRY order", cid, symbol, side, body.qty); return { dry: true }; }
  const r = await api("/v1/orders", { method: "POST", body });
  const o = (r.data && (r.data.order || r.data)) || {};
  log("order", cid, symbol, side, body.qty, "->", r.status,
      o.status || o.state || JSON.stringify(r.data).slice(0, 160));
  return o;
}

async function cycle() {
  const now = Date.now();
  const today = new Date(now).toISOString().slice(0, 10);
  const equity = equityOf((await api("/v1/account")).data);
  const pos = positionsOf((await api("/v1/positions")).data);
  if (state.day !== today) { state.day = today; state.dayStart = equity; }
  state.peak = Math.max(state.peak, equity);
  const dayRet = equity / state.dayStart - 1;
  const dd = equity / state.peak - 1;
  log(`tick equity=${equity.toFixed(2)} dayRet=${(dayRet * 100).toFixed(3)}% dd=${(dd * 100).toFixed(2)}% pos=${JSON.stringify(pos)} seq=${state.seq} plan=${state.plan ? state.plan.coin + (state.plan.side > 0 ? " long" : " short") : "none"}`);
  save();
  if (now > DEADLINE) { log("deadline passed, idle"); return; }
  const flatten = async why => {
    for (const [sym, q] of Object.entries(pos))
      await place(sym, q > 0 ? "sell" : "buy", Math.abs(q));
    log("flatten:", why);
  };
  if (dd <= -0.25 && !state.halted) { state.halted = true; await flatten("breaker -25%"); save(); return; }
  if (state.halted) return;
  if (now > DEADLINE - 3600e3) { if (Object.keys(pos).length) await flatten("pre-deadline"); return; }
  if (state.lockedDay === today) return;
  if (dayRet >= LOCK || dayRet <= STOP) {
    await flatten(dayRet >= LOCK ? "day profit lock" : "day loss stop");
    state.lockedDay = today; save(); return;
  }
  if (dd <= -0.15) { log("breaker -15%: no new entries"); return; }
  if (state.planDay !== today) {
    if (Object.keys(pos).length) { await flatten("new day, close old book"); return; }
    const sig = await signal();
    if (!sig) { log("no signal (fetch failed), retry next cycle"); return; }
    state.plan = { coin: sig.coin, side: sig.z >= 0 ? 1 : -1, price: sig.price, z: sig.z };
    state.planDay = today; save();
    log("plan", today, state.plan.coin, state.plan.side > 0 ? "long" : "short",
        "z=" + sig.z.toFixed(2), "px=" + sig.price);
  }
  const sym = state.plan.coin + "-PERP.HYPERLIQUID";
  const fresh = await candles(state.plan.coin);
  if (fresh) state.plan.price = fresh[fresh.length - 1];
  const held = pos[sym] || 0;
  const targetQty = state.plan.side * GROSS * equity / state.plan.price;
  const gap = targetQty - held;
  if (Math.abs(gap * state.plan.price) > 0.05 * equity) {
    const chunkQty = Math.sign(gap) * Math.min(Math.abs(gap), CHUNK * equity / state.plan.price);
    await place(sym, chunkQty > 0 ? "buy" : "sell", Math.abs(chunkQty));
  }
}

log("basalt start commit8=" + COMMIT8 + " dry=" + DRY);
await cycle().catch(e => log("cycle error (retry next):", String(e).slice(0, 160)));
if (!ONCE) setInterval(() => cycle().catch(e => log("cycle error (retry next):", String(e).slice(0, 160))), 60000);
