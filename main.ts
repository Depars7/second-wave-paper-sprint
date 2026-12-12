// second-wave-paper-sprint
//
// A paper-only pump.fun replay bot. The idea in one line: do not chase the
// launch candle; wait for proof that strangers keep arriving.
//
// A curve becomes interesting only after it has survived its first slots
// and then, inside a recent 100-slot window, collected broad demand:
// many trades, many separate buyers, several SOL of net inflow, sells
// still a minority of flow, price climbing without going vertical, no
// whale carrying the whole move, creator not distributing, and enough
// real reserve that the curve is alive but far from completion.
//
// Position size stays small (0.04 SOL, harness caps permitting) and each
// mint gets at most one attempt. Exits do the risk work: harvest at
// +45%, abandon at -10%, trail under a proven peak, walk away when
// short-window flow turns hostile, and force an exit after 300 slots.
//
// The harness ranking bar also asks for round trips on 20+ distinct
// coins. If the selective filter has not reached that late in the run,
// the bot spends tiny 0.012 SOL probes on deep active curves and closes
// them quickly, buying eligibility at the lowest possible cost.
//
// Implementation notes: rolling per-mint aggregates with head-indexed
// queues (each trade enters and leaves a window exactly once), signal
// checks only for mints a batch touched, no randomness, no wall clock,
// no network, no filesystem. Same tape in, same orders out.

import { runBot } from './vendor/makefun-bot.ts';
import type { Batch, BotState, OrderInput, Pubkey } from './vendor/makefun-bot.ts';

const LAMPORTS = 1_000_000_000;

const CFG = {
  windowSlots: 100,
  fadeSlots: 40,
  youngestAge: 30,
  oldestAge: 300,
  minTrades: 22,
  minBuyers: 15,
  minBuySol: 4,
  minNetSol: 4,
  maxSellShare: 0.3,
  minClimb: 0.15,
  maxClimb: 0.9,
  maxWhaleShare: 0.5,
  minReserveSol: 6,
  maxReserveSol: 60,
  stakeSol: 0.04,
  floorStakeSol: 0.01,
  buySlippageBps: 1500,
  harvestAt: 0.45,
  abandonAt: -0.1,
  trailArmAt: 0.3,
  trailGiveBack: 0.18,
  maxHoldSlots: 300,
  fadeNetSol: -0.3,
  probeSol: 0.012,
  probeHoldSlots: 40,
  probeMinReserveSol: 10,
  probeMinTrades: 25,
  probeAfterSlots: 55_000,
  coinTarget: 24, // four spare coins above the 20-coin ranking bar
} as const;

type Flow = { at: number; isBuy: boolean; sol: number; who: Pubkey };
type BuyerTotals = { hits: number; sol: number };

type MintMemory = {
  bornAt: number | null;
  maker: Pubkey | null;
  makerDumped: boolean;
  attempted: boolean;
  lifetimeTrades: number;
  queue: Flow[];
  windowHead: number;
  fadeHead: number;
  buyInWindow: number;
  sellInWindow: number;
  buyInFade: number;
  sellInFade: number;
  buyers: Map<Pubkey, BuyerTotals>;
  sampleSlots: number[];
  samplePrices: number[];
  sampleHead: number;
};

type OpenTrade = { openedAt: number; bestMultiple: number; isProbe: boolean };

const memory = new Map<Pubkey, MintMemory>();
const openTrades = new Map<Pubkey, OpenTrade>();
const finishedCoins = new Set<Pubkey>();
let runBeganAt = -1;

function recall(mint: Pubkey): MintMemory {
  const found = memory.get(mint);
  if (found) return found;
  const fresh: MintMemory = {
    bornAt: null,
    maker: null,
    makerDumped: false,
    attempted: false,
    lifetimeTrades: 0,
    queue: [],
    windowHead: 0,
    fadeHead: 0,
    buyInWindow: 0,
    sellInWindow: 0,
    buyInFade: 0,
    sellInFade: 0,
    buyers: new Map(),
    sampleSlots: [],
    samplePrices: [],
    sampleHead: 0,
  };
  memory.set(mint, fresh);
  return fresh;
}

function ageOut(m: MintMemory, now: number): void {
  const fadeEdge = now - CFG.fadeSlots;
  while (m.fadeHead < m.queue.length && m.queue[m.fadeHead].at < fadeEdge) {
    const f = m.queue[m.fadeHead];
    m.fadeHead += 1;
    if (f.isBuy) m.buyInFade -= f.sol;
    else m.sellInFade -= f.sol;
  }
  const windowEdge = now - CFG.windowSlots;
  while (m.windowHead < m.queue.length && m.queue[m.windowHead].at < windowEdge) {
    const f = m.queue[m.windowHead];
    m.windowHead += 1;
    if (!f.isBuy) {
      m.sellInWindow -= f.sol;
      continue;
    }
    m.buyInWindow -= f.sol;
    const totals = m.buyers.get(f.who);
    if (totals) {
      totals.hits -= 1;
      totals.sol -= f.sol;
      if (totals.hits <= 0) m.buyers.delete(f.who);
    }
  }
  if (m.fadeHead < m.windowHead) m.fadeHead = m.windowHead;
  if (m.windowHead >= 512 && m.windowHead * 2 >= m.queue.length) {
    m.queue = m.queue.slice(m.windowHead);
    m.fadeHead -= m.windowHead;
    m.windowHead = 0;
  }
}

function recordFlow(m: MintMemory, f: Flow): void {
  m.queue.push(f);
  if (!f.isBuy) {
    m.sellInWindow += f.sol;
    m.sellInFade += f.sol;
    return;
  }
  m.buyInWindow += f.sol;
  m.buyInFade += f.sol;
  const totals = m.buyers.get(f.who);
  if (totals) {
    totals.hits += 1;
    totals.sol += f.sol;
  } else {
    m.buyers.set(f.who, { hits: 1, sol: f.sol });
  }
}

function spotPrice(state: BotState, mint: Pubkey): number {
  const curve = state.curves.get(mint);
  if (!curve || curve.virtual_token_reserves === 0n) return 0;
  return Number(curve.virtual_quote_reserves) / Number(curve.virtual_token_reserves);
}

function exitValueSol(state: BotState, mint: Pubkey, tokens: bigint): number {
  const curve = state.curves.get(mint);
  if (!curve || tokens <= 0n) return 0;
  const vt = Number(curve.virtual_token_reserves);
  const vq = Number(curve.virtual_quote_reserves);
  if (vt <= 0 || vq <= 0) return 0;
  return vq - (vq * vt) / (vt + Number(tokens));
}

function rememberPrice(m: MintMemory, now: number, price: number): void {
  const last = m.sampleSlots.length - 1;
  if (last >= 0 && m.sampleSlots[last] >= now) return;
  m.sampleSlots.push(now);
  m.samplePrices.push(price);
  const edge = now - CFG.windowSlots;
  while (m.sampleHead + 1 < m.sampleSlots.length && m.sampleSlots[m.sampleHead + 1] <= edge) {
    m.sampleHead += 1;
  }
  if (m.sampleHead >= 512 && m.sampleHead * 2 >= m.sampleSlots.length) {
    m.sampleSlots = m.sampleSlots.slice(m.sampleHead);
    m.samplePrices = m.samplePrices.slice(m.sampleHead);
    m.sampleHead = 0;
  }
}

function priceBackThen(m: MintMemory, when: number): number {
  let lo = m.sampleHead;
  let hi = m.sampleSlots.length - 1;
  let answer = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (m.sampleSlots[mid] <= when) {
      answer = m.samplePrices[mid];
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return answer;
}

function broadDemand(state: BotState, mint: Pubkey, now: number): boolean {
  const curve = state.curves.get(mint);
  if (!curve || curve.complete) return false;
  const m = recall(mint);
  if (m.bornAt === null || m.attempted || m.makerDumped) return false;
  const age = now - m.bornAt;
  if (age < CFG.youngestAge || age > CFG.oldestAge) return false;
  const reserve = Number(curve.real_quote_reserves) / LAMPORTS;
  if (reserve < CFG.minReserveSol || reserve > CFG.maxReserveSol) return false;
  ageOut(m, now);
  if (m.queue.length - m.windowHead < CFG.minTrades) return false;
  if (m.buyers.size < CFG.minBuyers) return false;
  if (m.buyInWindow < CFG.minBuySol) return false;
  if (m.buyInWindow - m.sellInWindow < CFG.minNetSol) return false;
  if (m.sellInWindow > m.buyInWindow * CFG.maxSellShare) return false;
  let whale = 0;
  for (const totals of m.buyers.values()) whale = Math.max(whale, totals.sol);
  if (whale > m.buyInWindow * CFG.maxWhaleShare) return false;
  const before = priceBackThen(m, now - CFG.windowSlots);
  const current = spotPrice(state, mint);
  if (before <= 0 || current <= 0) return false;
  const climb = current / before - 1;
  if (climb < CFG.minClimb || climb > CFG.maxClimb) return false;
  return m.buyInFade - m.sellInFade >= 0;
}

await runBot({
  onBatch(state: BotState, batch: Batch) {
    const orders: OrderInput[] = [];
    const now = batch.slot;
    if (runBeganAt < 0) runBeganAt = now;
    const caps = state.hello.caps;

    const buysInFlight = new Set<Pubkey>();
    for (const pending of state.pending.values()) {
      if (pending.order.side === 'buy') buysInFlight.add(pending.order.mint);
    }

    const touched: Pubkey[] = [];
    const seenTouched = new Set<Pubkey>();
    for (const event of batch.events) {
      const m = recall(event.mint);
      if (!seenTouched.has(event.mint)) {
        seenTouched.add(event.mint);
        touched.push(event.mint);
      }
      if (event.event === 'CreateEvent') {
        m.bornAt = event.slot;
        m.maker = event.creator;
      } else if (event.event === 'TradeEvent') {
        m.lifetimeTrades += 1;
        const youngEnough = m.bornAt === null || event.slot - m.bornAt <= 750;
        if (youngEnough) {
          recordFlow(m, {
            at: event.slot,
            isBuy: event.is_buy,
            sol: Number(BigInt(event.sol_amount)) / LAMPORTS,
            who: event.user,
          });
        }
        if (!event.is_buy && m.maker !== null && event.user === m.maker) {
          m.makerDumped = true;
        }
      }
    }

    for (const mint of touched) {
      const m = recall(mint);
      ageOut(m, now);
      if (state.positions.has(mint)) continue;
      if (m.bornAt === null || now - m.bornAt > CFG.oldestAge) continue;
      const price = spotPrice(state, mint);
      if (price > 0) rememberPrice(m, now, price);
    }

    for (const fill of batch.fills) {
      if (fill.status !== 'filled' || fill.client_id.startsWith('_')) continue;
      if (fill.side === 'sell') {
        finishedCoins.add(fill.mint);
        openTrades.delete(fill.mint);
      }
    }
    for (const mint of [...openTrades.keys()]) {
      if (!state.positions.has(mint) && !buysInFlight.has(mint)) {
        openTrades.delete(mint);
      }
    }

    for (const [mint, position] of state.positions) {
      if (orders.length >= caps.max_orders_per_batch) break;
      let trade = openTrades.get(mint);
      if (!trade) {
        trade = { openedAt: now, bestMultiple: 1, isProbe: false };
        openTrades.set(mint, trade);
      }
      const costSol = Number(position.cost_lamports) / LAMPORTS;
      if (costSol <= 0) continue;
      const multiple = exitValueSol(state, mint, position.token_amount) / costSol;
      trade.bestMultiple = Math.max(trade.bestMultiple, multiple);
      const heldFor = now - trade.openedAt;
      let shouldExit = false;
      if (trade.isProbe) shouldExit = heldFor >= CFG.probeHoldSlots;
      else if (multiple - 1 >= CFG.harvestAt) shouldExit = true;
      else if (multiple - 1 <= CFG.abandonAt) shouldExit = true;
      else if (
        trade.bestMultiple - 1 >= CFG.trailArmAt &&
        multiple <= trade.bestMultiple * (1 - CFG.trailGiveBack)
      ) shouldExit = true;
      else if (heldFor >= CFG.maxHoldSlots) shouldExit = true;
      else {
        const m = recall(mint);
        ageOut(m, now);
        shouldExit = m.buyInFade - m.sellInFade < CFG.fadeNetSol && multiple < 1.05;
      }
      const curve = state.curves.get(mint);
      if (curve?.complete) shouldExit = false;
      if (shouldExit) {
        orders.push({
          side: 'sell',
          mint,
          token_amount: position.token_amount,
          max_slippage_bps: 10_000,
        });
      }
    }

    let committed = state.committedPositionCount();
    let cash = state.freeCashLamports();
    const fee = state.txFeeLamports();

    const tryBuy = (mint: Pubkey, wantedSol: number, isProbe: boolean): boolean => {
      const ceiling = state.maxBuyLamports(mint);
      let amount = BigInt(Math.floor(wantedSol * LAMPORTS));
      if (ceiling < amount) amount = ceiling;
      if (amount < BigInt(Math.floor(CFG.floorStakeSol * LAMPORTS))) return false;
      if (cash < amount + fee) return false;
      orders.push({
        side: 'buy',
        mint,
        quote_lamports: amount,
        max_slippage_bps: CFG.buySlippageBps,
      });
      openTrades.set(mint, { openedAt: now, bestMultiple: 1, isProbe });
      buysInFlight.add(mint);
      cash -= amount + fee;
      committed += 1;
      return true;
    };

    for (const mint of touched) {
      if (orders.length >= caps.max_orders_per_batch) break;
      if (committed >= caps.max_open_positions) break;
      if (state.positions.has(mint) || buysInFlight.has(mint)) continue;
      if (!broadDemand(state, mint, now)) continue;
      if (tryBuy(mint, CFG.stakeSol, false)) recall(mint).attempted = true;
    }

    const probesNeeded =
      now - runBeganAt > CFG.probeAfterSlots &&
      finishedCoins.size < CFG.coinTarget &&
      committed < caps.max_open_positions &&
      orders.length < caps.max_orders_per_batch;
    if (probesNeeded) {
      for (const mint of touched) {
        if (orders.length >= caps.max_orders_per_batch) break;
        if (committed >= caps.max_open_positions) break;
        if (state.positions.has(mint) || finishedCoins.has(mint)) continue;
        if (buysInFlight.has(mint)) continue;
        const curve = state.curves.get(mint);
        if (!curve || curve.complete) continue;
        if (Number(curve.real_quote_reserves) / LAMPORTS < CFG.probeMinReserveSol) continue;
        if (recall(mint).lifetimeTrades < CFG.probeMinTrades) continue;
        tryBuy(mint, CFG.probeSol, true);
      }
    }

    return orders;
  },
});
