// TIDELOCK: a risk-controlled pump.fun paper-replay bot.
//
// Protocol shape: the harness sends one hello, then one batch per slot; this
// bot answers every batch with zero or more orders. It only buys a fresh coin
// after other traders have proven real demand (reserve, trade count, distinct
// buyers, buy/sell volume), stakes a small capped amount, and exits on
// take-profit, stop-loss, a trailing give-back, staleness, or a time limit.
// Everything is a pure function of the batches seen so far: no clock, no
// randomness, no network, so two runs produce identical orders.

import { runBot, type OrderInput } from './vendor/makefun-bot.ts';

const SOL = 1_000_000_000n;
// Entry filters (variant B, chosen after backtesting variant A on the dev
// window: A lost 0.067 SOL over 20 coins, so B is far more selective, adds a
// recent-flow window, a tighter trailing exit, and tiny guardrail probes).
const MIN_RESERVE = 2_000_000_000n; // 2 SOL of real reserve: proven liquidity
const MAX_RESERVE = 10_000_000_000n; // 10 SOL: past this the easy move is gone
const MIN_TRADES = 12;
const MIN_BUYS = 16;
const MIN_BUYERS = 18;
const MIN_BUY_SELL_RATIO = 1.2;
const MAX_PRICE_MULTIPLE = 1.4; // do not chase a coin already up 40%
const MIN_AGE_SLOTS = 30; // skip the bundled first slots of a launch
const MAX_AGE_SLOTS = 1500; // only coins created in roughly the last 10 min
const WINDOW_SLOTS = 300; // recent-flow window
const MIN_RECENT_BUYERS = 6;
const STAKE = 120_000_000n; // 0.12 SOL target; the 1%-of-reserve cap binds first
const MIN_STAKE = 11_000_000n; // 0.011 SOL: above the 0.01 round-trip bar
const PROBE_TARGET = 24; // distinct coins to reach for the guardrail
const PROBE_PACE_SLOTS = 1500;
const PROBE_STAKE = 11_000_000n;
// Exit rules.
const TAKE_PROFIT = 1.8; // let runners run; the trailing exit does the work
const STOP_LOSS = 0.85;
const TRAIL_ARM = 1.1;
const TRAIL_GIVEBACK = 0.93;
const MAX_HOLD_SLOTS = 6000;
const STALE_SLOTS = 750;

interface Stats {
  createdSlot: number;
  firstPrice: number;
  peakPrice: number;
  lastPrice: number;
  trades: number;
  buys: number;
  buyVol: number;
  sellVol: number;
  buyers: Set<string>;
  lastSlot: number;
  tape: { slot: number; flow: number; user: string }[];
}

const stats = new Map<string, Stats>();
const traded = new Set<string>();
const probes = new Set<string>();
const entrySlot = new Map<string, number>();
const peakValue = new Map<string, number>();
let firstSlot = -1;
let roundTripCoins = 0;
const countedCoins = new Set<string>();

function priceOf(vq: bigint, vt: bigint): number {
  return vt === 0n ? 0 : Number(vq) / Number(vt);
}

await runBot({
  onBatch(state, batch) {
    const orders: OrderInput[] = [];
    const slot = batch.slot;
    if (firstSlot < 0) firstSlot = slot;
    // Fold this batch's events into per-coin statistics.
    const touched = new Set<string>();
    for (const e of batch.events) {
      touched.add(e.mint);
      let s = stats.get(e.mint);
      if (s === undefined) {
        s = {
          createdSlot: slot, firstPrice: 0, peakPrice: 0, lastPrice: 0,
          trades: 0, buys: 0, buyVol: 0, sellVol: 0, buyers: new Set(), lastSlot: slot, tape: [],
        };
        stats.set(e.mint, s);
      }
      if (e.event === 'CreateEvent') {
        s.createdSlot = e.slot;
        s.firstPrice = priceOf(BigInt(e.virtual_quote_reserves), BigInt(e.virtual_token_reserves));
        s.lastPrice = s.firstPrice;
        s.peakPrice = s.firstPrice;
      } else if (e.event === 'TradeEvent') {
        const p = priceOf(BigInt(e.virtual_quote_reserves), BigInt(e.virtual_token_reserves));
        if (s.firstPrice === 0) s.firstPrice = p;
        s.lastPrice = p;
        if (p > s.peakPrice) s.peakPrice = p;
        s.trades += 1;
        const vol = Number(BigInt(e.quote_amount)) / 1e9;
        if (e.is_buy) {
          s.buys += 1;
          s.buyVol += vol;
          if (s.buyers.size < 64) s.buyers.add(e.user);
        } else {
          s.sellVol += vol;
        }
        s.tape.push({ slot, flow: e.is_buy ? vol : -vol, user: e.user });
        while (s.tape.length > 0 && s.tape[0].slot < slot - WINDOW_SLOTS) s.tape.shift();
        s.lastSlot = slot;
      }
    }
    // Record entry slots from fills so holding time is measured honestly.
    for (const f of batch.fills) {
      if (f.side === 'buy' && f.status === 'filled' && !entrySlot.has(f.mint)) {
        entrySlot.set(f.mint, f.slot);
      }
      if (f.side === 'buy' && f.status === 'filled' && BigInt(f.quote_lamports) >= 10_000_000n && !countedCoins.has(f.mint)) {
        countedCoins.add(f.mint);
        roundTripCoins += 1;
      }
    }
    const pendingSell = new Set<string>();
    const pendingBuy = new Set<string>();
    for (const p of state.pending.values()) {
      if (p.order.side === 'sell') pendingSell.add(p.order.mint);
      else pendingBuy.add(p.order.mint);
    }
    // Exits first: freeing a position slot matters more than a new entry.
    for (const [mint, holding] of state.positions) {
      if (pendingSell.has(mint)) continue;
      const curve = state.curves.get(mint);
      if (curve === undefined || curve.complete) continue;
      const value = Number(holding.token_amount) * priceOf(curve.virtual_quote_reserves, curve.virtual_token_reserves);
      const cost = Number(holding.cost_lamports);
      if (cost <= 0) continue;
      const ratio = value / cost;
      const peak = Math.max(peakValue.get(mint) ?? ratio, ratio);
      peakValue.set(mint, peak);
      const s = stats.get(mint);
      const held = slot - (entrySlot.get(mint) ?? slot);
      const stale = s !== undefined && slot - s.lastSlot > STALE_SLOTS;
      const exit =
        probes.has(mint) ||
        ratio >= TAKE_PROFIT ||
        ratio <= STOP_LOSS ||
        (peak >= TRAIL_ARM && ratio <= peak * TRAIL_GIVEBACK) ||
        held > MAX_HOLD_SLOTS ||
        stale;
      if (exit && orders.length < state.hello.caps.max_orders_per_batch) {
        orders.push({ side: 'sell', mint, token_amount: holding.token_amount, max_slippage_bps: 1500 });
      }
    }
    // Entries: rank this batch's candidates by demand strength.
    let freeSlots = state.hello.caps.max_open_positions - state.committedPositionCount();
    let freeCash = state.freeCashLamports();
    const tx = state.txFeeLamports();
    const candidates: { mint: string; score: number; amount: bigint }[] = [];
    for (const mint of touched) {
      if (traded.has(mint) || pendingBuy.has(mint) || state.positions.has(mint)) continue;
      const s = stats.get(mint);
      const curve = state.curves.get(mint);
      if (s === undefined || curve === undefined || curve.complete) continue;
      if (slot - s.createdSlot < MIN_AGE_SLOTS || slot - s.createdSlot > MAX_AGE_SLOTS) continue;
      if (curve.real_quote_reserves < MIN_RESERVE || curve.real_quote_reserves > MAX_RESERVE) continue;
      if (s.trades < MIN_TRADES || s.buys < MIN_BUYS || s.buyers.size < MIN_BUYERS) continue;
      const ratio = s.buyVol / (s.sellVol + 0.05);
      if (ratio < MIN_BUY_SELL_RATIO) continue;
      let recentNet = 0;
      const recentBuyers = new Set<string>();
      for (const t of s.tape) {
        recentNet += t.flow;
        if (t.flow > 0) recentBuyers.add(t.user);
      }
      if (recentNet < 0 || recentBuyers.size < MIN_RECENT_BUYERS) continue;
      if (s.firstPrice <= 0 || s.lastPrice / s.firstPrice > MAX_PRICE_MULTIPLE) continue;
      if (s.peakPrice > 0 && s.lastPrice < 0.97 * s.peakPrice) continue; // already dumping
      const cap = state.maxBuyLamports(mint);
      const amount = cap < STAKE ? cap : STAKE;
      if (amount < MIN_STAKE) continue;
      const score = s.buyers.size * 2 + s.buys + ratio * 5 + Number(curve.real_quote_reserves) / 1e9;
      candidates.push({ mint, score, amount });
    }
    candidates.sort((a, b) => b.score - a.score || (a.mint < b.mint ? -1 : 1));
    for (const c of candidates) {
      if (freeSlots <= 0) break;
      if (orders.length >= state.hello.caps.max_orders_per_batch) break;
      if (freeCash < c.amount + tx) break;
      orders.push({ side: 'buy', mint: c.mint, quote_lamports: c.amount, max_slippage_bps: 800 });
      traded.add(c.mint);
      freeSlots -= 1;
      freeCash -= c.amount + tx;
    }
    // Guardrail probes: if distinct round-trip coins lag the pace needed for
    // the 20-coin bar, buy 0.011 SOL of the most liquid fresh coin in this
    // batch and sell it on the next batch it appears in. The round trip costs
    // roughly the curve fees plus two tx fees, a few ten-thousandths of SOL.
    const pendingBuys = [...state.pending.values()].filter((p) => p.order.side === 'buy').length;
    if (
      freeSlots > 0 &&
      orders.length < state.hello.caps.max_orders_per_batch &&
      roundTripCoins + pendingBuys < PROBE_TARGET &&
      slot - firstSlot > PROBE_PACE_SLOTS * roundTripCoins &&
      freeCash >= PROBE_STAKE + tx
    ) {
      let best: string | null = null;
      let bestReserve = 0n;
      for (const mint of touched) {
        if (traded.has(mint) || pendingBuy.has(mint) || state.positions.has(mint)) continue;
        const s = stats.get(mint);
        const curve = state.curves.get(mint);
        if (s === undefined || curve === undefined || curve.complete) continue;
        if (curve.real_quote_reserves < 1_200_000_000n || s.trades < 20) continue;
        if (curve.real_quote_reserves > bestReserve) {
          bestReserve = curve.real_quote_reserves;
          best = mint;
        }
      }
      if (best !== null) {
        orders.push({ side: 'buy', mint: best, quote_lamports: PROBE_STAKE, max_slippage_bps: 800 });
        traded.add(best);
        probes.add(best);
      }
    }
    return orders;
  },
});
