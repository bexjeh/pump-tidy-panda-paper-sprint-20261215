// Tidy Panda paper sprint bot: dip-bounce breadth with staged adds and recycling.
// Reads agent-fun/replay/v2 newline JSON on stdin, replies one order batch per batch.
// Measured plateau: bounce 1.05, staged adds on 1% steps toward an 8 SOL target,
// adds allowed while liquidation gain is above -5%, take profit +25%, stop -12%,
// stall recycling after 1500 slots, and a 30% equity-drawdown buy halt.
const CFG = {
  bounce: 1.05,
  targetSol: 8.0,
  addMinGain: -0.05,
  takeProfit: 0.25,
  stopLoss: -0.12,
  minRealSol: 25,
  dipDepth: 1.12,
  minBuyers: 6,
  addStep: 1.01,
  sleeveMaxFilled: 3,
  sleeveTargetSol: 1.5,
  stallSlots: 1500,
  addCooldownSlots: 0,
  slipBps: 4000,
  haltDrawdown: 0.30,
};
type MintState = {
  mint: string; px: number; peak: number; lowSincePeak: number;
  realSol: number; vSol: number; vTok: number; buyers: Set<string>;
  buySol: number; sellSol: number; trades: number; lastSlot: number;
  bornSlot: number; complete: boolean; recentBuySol: number; recentSlot: number;
};
type PositionState = {
  mint: string; lane: string; openedSlot: number; lastAddSlot: number;
  spentSol: number; peakGain: number; adds: number; lastAddPx: number;
};
const mints = new Map<string, MintState>();
const positions = new Map<string, PositionState>();
const tradedMints = new Set<string>();
let cashSol = 10;
let orderSeq = 0;
let sleeveFilled = 0;
let sleevePending = 0;
const pendingLane = new Map<string, string>();
const pendingBuyMint = new Set<string>();
const exitedMints = new Set<string>();
let peakEquitySol = 10;
let buysHalted = false;

function tidyMint(mint: string, slot: number): MintState {
  let st = mints.get(mint);
  if (!st) {
    st = { mint, px: 0, peak: 0, lowSincePeak: 0, realSol: 0, vSol: 0, vTok: 0,
      buyers: new Set<string>(), buySol: 0, sellSol: 0, trades: 0,
      lastSlot: slot, bornSlot: slot, complete: false, recentBuySol: 0, recentSlot: slot };
    mints.set(mint, st);
  }
  return st;
}
function tidyObserve(st: MintState, vSolLamports: number, vTokRaw: number, realLamports: number, slot: number): void {
  if (!(vSolLamports > 0) || !(vTokRaw > 0)) return;
  st.vSol = vSolLamports / 1e9;
  st.vTok = vTokRaw;
  st.realSol = realLamports / 1e9;
  st.px = st.vSol / st.vTok;
  st.lastSlot = slot;
  if (st.px > st.peak) { st.peak = st.px; st.lowSincePeak = st.px; }
  else if (st.lowSincePeak === 0 || st.px < st.lowSincePeak) st.lowSincePeak = st.px;
}
function tidyLiquidationGain(st: MintState, tokenAmount: number, costSol: number): number {
  if (!(costSol > 0) || !(tokenAmount > 0) || !(st.vTok > 0)) return 0;
  const curveOut = st.vSol - (st.vSol * st.vTok) / (st.vTok + tokenAmount);
  const cappedOut = Math.min(curveOut, st.realSol);
  return cappedOut / costSol - 1;
}
function tidyMaxBuySol(st: MintState): number {
  return 0.99 * 0.01 * st.realSol;
}
function tidyBuyOrder(orders: any[], st: MintState, solAmount: number, lane: string): boolean {
  if (buysHalted) return false;
  const capped = Math.min(solAmount, tidyMaxBuySol(st), cashSol * 0.98);
  if (!(capped >= 0.011)) return false;
  orderSeq += 1;
  const clientId = "tp" + orderSeq + "-" + lane;
  orders.push({ side: "buy", client_id: clientId, mint: st.mint,
    quote_lamports: String(Math.floor(capped * 1e9)), max_slippage_bps: CFG.slipBps });
  pendingLane.set(clientId, lane);
  pendingBuyMint.add(st.mint);
  if (lane === "sleeve") sleevePending += 1;
  cashSol -= capped;
  return true;
}
function tidySellOrder(orders: any[], mint: string, tokenAmount: number): void {
  if (!(tokenAmount > 0)) return;
  orderSeq += 1;
  orders.push({ side: "sell", client_id: "tp" + orderSeq + "-exit", mint,
    token_amount: String(Math.floor(tokenAmount)), max_slippage_bps: CFG.slipBps });
}
function tidyDipScore(st: MintState): number {
  const depth = st.lowSincePeak > 0 ? st.peak / st.lowSincePeak : 1;
  const rebound = st.lowSincePeak > 0 ? st.px / st.lowSincePeak : 1;
  const buyShare = st.buySol + st.sellSol > 0 ? st.buySol / (st.buySol + st.sellSol) : 0;
  return depth * rebound * (0.5 + buyShare) * Math.min(2, st.buyers.size / 12);
}
function tidyIsDipEntry(st: MintState, slot: number): boolean {
  if (st.complete || st.realSol < CFG.minRealSol || st.px <= 0) return false;
  if (st.buyers.size < CFG.minBuyers) return false;
  if (slot - st.lastSlot > 400) return false;
  const depth = st.lowSincePeak > 0 ? st.peak / st.lowSincePeak : 1;
  const rebound = st.lowSincePeak > 0 ? st.px / st.lowSincePeak : 1;
  if (depth < CFG.dipDepth) return false;
  if (rebound < CFG.bounce) return false;
  if (st.px > st.peak * 0.98) return false;
  const buyShare = st.buySol + st.sellSol > 0 ? st.buySol / (st.buySol + st.sellSol) : 0;
  return buyShare >= 0.40;
}
function tidyIsSleeveEntry(st: MintState, slot: number): boolean {
  if (st.complete || st.px <= 0) return false;
  if (st.realSol < 6 || st.realSol > 55) return false;
  if (st.buyers.size < 14) return false;
  if (slot - st.lastSlot > 200) return false;
  if (st.px < st.peak * 0.985) return false;
  const buyShare = st.buySol + st.sellSol > 0 ? st.buySol / (st.buySol + st.sellSol) : 0;
  return buyShare >= 0.62 && st.recentBuySol >= 1.2;
}
function tidyHandleBatch(msg: any): any[] {
  const slot = Number(msg.slot || 0);
  for (const ev of msg.events || []) {
    if (ev.event === "CreateEvent") {
      const st = tidyMint(ev.mint, slot);
      tidyObserve(st, Number(ev.virtual_sol_reserves), Number(ev.virtual_token_reserves), 0, slot);
    } else if (ev.event === "TradeEvent") {
      const st = tidyMint(ev.mint, slot);
      tidyObserve(st, Number(ev.virtual_sol_reserves), Number(ev.virtual_token_reserves),
        Number(ev.real_sol_reserves), slot);
      st.trades += 1;
      const solAmt = Number(ev.sol_amount) / 1e9;
      if (slot - st.recentSlot > 750) { st.recentBuySol = 0; st.recentSlot = slot; }
      if (ev.is_buy) { st.buyers.add(ev.user); st.buySol += solAmt; st.recentBuySol += solAmt; }
      else st.sellSol += solAmt;
    } else if (ev.event === "CompleteEvent") {
      tidyMint(ev.mint, slot).complete = true;
    }
  }
  for (const mark of msg.marks || []) {
    const st = tidyMint(mark.mint, slot);
    tidyObserve(st, Number(mark.virtual_quote_reserves), Number(mark.virtual_token_reserves),
      Number(mark.real_quote_reserves), slot);
  }
  for (const fill of msg.fills || []) {
    const lane = pendingLane.get(fill.client_id);
    if (lane !== undefined) {
      pendingLane.delete(fill.client_id);
      pendingBuyMint.delete(fill.mint);
      if (lane === "sleeve") {
        sleevePending = Math.max(0, sleevePending - 1);
        if (fill.status === "filled") sleeveFilled += 1;
      }
      if (fill.status === "filled" && !positions.has(fill.mint)) {
        positions.set(fill.mint, { mint: fill.mint, lane, openedSlot: slot,
          lastAddSlot: slot, spentSol: Number(fill.quote_lamports) / 1e9, peakGain: 0, adds: 1,
          lastAddPx: mints.get(fill.mint)?.px || 0 });
      }
    }
  }
  const account = msg.account || { cash_lamports: "10000000000", positions: [] };
  cashSol = Number(account.cash_lamports) / 1e9;
  const held = new Map<string, any>();
  for (const pos of account.positions || []) held.set(pos.mint, pos);
  for (const mint of Array.from(positions.keys())) {
    if (!held.has(mint) && !pendingBuyMint.has(mint)) positions.delete(mint);
  }
  for (const pos of account.positions || []) {
    tradedMints.add(pos.mint);
    if (!positions.has(pos.mint)) {
      positions.set(pos.mint, { mint: pos.mint, lane: "dip", openedSlot: slot,
        lastAddSlot: slot, spentSol: Number(pos.cost_lamports) / 1e9, peakGain: 0, adds: 1,
        lastAddPx: mints.get(pos.mint)?.px || 0 });
    }
  }
  let equitySol = cashSol;
  for (const pos of account.positions || []) {
    const st = mints.get(pos.mint);
    if (!st || !(st.vTok > 0)) continue;
    const tok = Number(pos.token_amount);
    equitySol += Math.min(st.vSol - (st.vSol * st.vTok) / (st.vTok + tok), st.realSol);
  }
  if (equitySol > peakEquitySol) peakEquitySol = equitySol;
  if (equitySol < peakEquitySol * (1 - CFG.haltDrawdown)) buysHalted = true;
  const orders: any[] = [];
  const exiting = new Set<string>();
  // Exits first: take profit, stop, completion, and the stall recycler.
  for (const pos of account.positions || []) {
    const st = mints.get(pos.mint);
    const book = positions.get(pos.mint);
    if (!st || !book) continue;
    const costSol = Number(pos.cost_lamports) / 1e9;
    book.spentSol = costSol;
    const gain = tidyLiquidationGain(st, Number(pos.token_amount), costSol);
    if (gain > book.peakGain) book.peakGain = gain;
    const age = slot - book.openedSlot;
    const stalled = age > CFG.stallSlots && gain < 0.05 && gain > CFG.stopLoss;
    if (gain >= CFG.takeProfit || gain <= CFG.stopLoss || st.complete || stalled) {
      tidySellOrder(orders, pos.mint, Number(pos.token_amount));
      exiting.add(pos.mint);
      exitedMints.add(pos.mint);
    }
  }
  // Staged adds: keep adding toward the target while gain is not deeply negative.
  const addCandidates: { st: MintState; book: PositionState; gain: number }[] = [];
  for (const pos of account.positions || []) {
    if (exiting.has(pos.mint)) continue;
    const st = mints.get(pos.mint);
    const book = positions.get(pos.mint);
    if (!st || !book || st.complete) continue;
    const target = book.lane === "sleeve" ? CFG.sleeveTargetSol : CFG.targetSol;
    if (book.spentSol >= target) continue;
    if (slot - book.lastAddSlot < CFG.addCooldownSlots) continue;
    const gain = tidyLiquidationGain(st, Number(pos.token_amount), Number(pos.cost_lamports) / 1e9);
    if (gain < CFG.addMinGain) continue;
    if (book.lastAddPx > 0 && st.px < book.lastAddPx * CFG.addStep) continue;
    if (st.realSol < CFG.minRealSol * 0.7) continue;
    addCandidates.push({ st, book, gain });
  }
  addCandidates.sort((a, b) => b.gain - a.gain);
  for (const cand of addCandidates) {
    if (orders.length >= 15) break;
    const target = cand.book.lane === "sleeve" ? CFG.sleeveTargetSol : CFG.targetSol;
    if (tidyBuyOrder(orders, cand.st, target - cand.book.spentSol, cand.book.lane)) {
      cand.book.lastAddSlot = slot;
      cand.book.adds += 1;
      cand.book.lastAddPx = cand.st.px;
    }
  }
  // Fresh entries fill free seats; dip lane first, then the crowd sleeve.
  const openCount = (account.positions || []).length + pendingBuyMint.size;
  let seats = Math.max(0, 5 - openCount);
  if (seats > 0 && cashSol > 0.25) {
    const dips: MintState[] = [];
    const sleeves: MintState[] = [];
    for (const st of mints.values()) {
      if (held.has(st.mint) || pendingBuyMint.has(st.mint) || exitedMints.has(st.mint)) continue;
      if (tidyIsDipEntry(st, slot)) dips.push(st);
      else if (tidyIsSleeveEntry(st, slot)) sleeves.push(st);
    }
    dips.sort((a, b) => tidyDipScore(b) - tidyDipScore(a));
    sleeves.sort((a, b) => b.recentBuySol - a.recentBuySol);
    for (const st of dips) {
      if (seats <= 0 || orders.length >= 15 || cashSol <= 0.25) break;
      if (tidyBuyOrder(orders, st, CFG.targetSol, "dip")) seats -= 1;
    }
    for (const st of sleeves) {
      if (seats <= 0 || orders.length >= 15 || cashSol <= 0.25) break;
      if (sleeveFilled + sleevePending >= CFG.sleeveMaxFilled) break;
      if (tidyBuyOrder(orders, st, CFG.sleeveTargetSol, "sleeve")) seats -= 1;
    }
  }
  return orders.slice(0, 16);
}
let tidyBuffer = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk: string) => {
  tidyBuffer += chunk;
  let cut = tidyBuffer.indexOf("\n");
  while (cut >= 0) {
    const line = tidyBuffer.slice(0, cut);
    tidyBuffer = tidyBuffer.slice(cut + 1);
    cut = tidyBuffer.indexOf("\n");
    if (!line.trim()) continue;
    let msg: any;
    try { msg = JSON.parse(line); } catch { continue; }
    if (msg.type === "batch") {
      const orders = tidyHandleBatch(msg);
      process.stdout.write(JSON.stringify({ type: "reply", seq: msg.seq, orders }) + "\n");
    }
  }
});
