// Nonogram solver: exact line deduction by automaton DP, queue propagation,
// and depth-first search with probing (a cell tentatively set both ways: a
// contradiction forces the other value, cells both probes decide alike are
// fixed by consensus, and branching reuses the best cell's probe results).
// One global work budget, counted in line solves and shared by the whole set,
// keeps the run deterministic (never the clock) and inside the wall: smaller
// puzzles are nearly free, so most of the budget flows to the large ones.
// Cell states: 0 unknown, 1 filled, 2 empty.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// One line's completion automaton: gap states 0..k (gap before block j;
// k = all blocks placed), then block j with t cells filled (1..b[j]) at
// offset (k+1) + sum(b[0..j-1]) + (t-1). prepare() runs forward/backward
// reachability against the line's known cells; deduce() then reads off the
// cells that take the same value in every completion.
function makeLine(n, blocks, cacheCtl) {
  const k = blocks.length;
  let S = k + 1;
  const off = new Array(k);
  for (let j = 0; j < k; j++) { off[j] = S; S += blocks[j]; }
  const tf = new Int32Array(S).fill(-1);
  const te = new Int32Array(S).fill(-1);
  for (let j = 0; j <= k; j++) {
    te[j] = j;
    if (j < k) tf[j] = off[j];
  }
  for (let j = 0; j < k; j++) {
    for (let t = 1; t <= blocks[j]; t++) {
      const s = off[j] + t - 1;
      if (t < blocks[j]) tf[s] = s + 1;
      else te[s] = j + 1;
    }
  }
  const accept = new Uint8Array(S);
  accept[k] = 1;
  if (k > 0) accept[off[k - 1] + blocks[k - 1] - 1] = 1;
  const F = new Uint8Array((n + 1) * S);
  const B = new Uint8Array((n + 1) * S);
  function prepare(cells) {
    F.fill(0); B.fill(0);
    F[0] = 1;
    for (let i = 0; i < n; i++) {
      const c = cells[i], base = i * S, nb = (i + 1) * S;
      const canF = c !== 2, canE = c !== 1;
      for (let s = 0; s < S; s++) {
        if (!F[base + s]) continue;
        if (canF && tf[s] >= 0) F[nb + tf[s]] = 1;
        if (canE && te[s] >= 0) F[nb + te[s]] = 1;
      }
    }
    let ok = false;
    for (let s = 0; s < S; s++) if (F[n * S + s] && accept[s]) { ok = true; break; }
    if (!ok) return false;
    for (let s = 0; s < S; s++) if (accept[s]) B[n * S + s] = 1;
    for (let i = n - 1; i >= 0; i--) {
      const c = cells[i], base = i * S, nb = (i + 1) * S;
      const canF = c !== 2, canE = c !== 1;
      for (let s = 0; s < S; s++) {
        if (canF && tf[s] >= 0 && B[nb + tf[s]]) { B[base + s] = 1; continue; }
        if (canE && te[s] >= 0 && B[nb + te[s]]) B[base + s] = 1;
      }
    }
    return true;
  }
  function deduce(cells, ded) {
    let changed = 0;
    for (let i = 0; i < n; i++) {
      ded[i] = 0;
      if (cells[i] !== 0) continue;
      const base = i * S, nb = (i + 1) * S;
      let pf = 0, pe = 0;
      for (let s = 0; s < S; s++) {
        if (!F[base + s]) continue;
        if (!pf && tf[s] >= 0 && B[nb + tf[s]]) pf = 1;
        if (!pe && te[s] >= 0 && B[nb + te[s]]) pe = 1;
        if (pf && pe) break;
      }
      if (!pf && !pe) return -1;
      if (!pf) { ded[i] = 2; changed++; }
      else if (!pe) { ded[i] = 1; changed++; }
    }
    return changed;
  }
  // Cached deduce: many probes re-solve identical line contents. The cache
  // is shared across the puzzle's lines through cacheCtl (bounded total).
  const cache = new Map();
  function deduceCached(cells, ded) {
    const key = cells.join(',');
    const hit = cache.get(key);
    if (hit !== undefined) {
      if (hit === null) return -2; // contradiction marker
      ded.set(hit);
      let ch = 0;
      for (let i = 0; i < n; i++) if (hit[i]) ch++;
      return ch;
    }
    if (!prepare(cells)) {
      if (cacheCtl.used < cacheCtl.limit) { cache.set(key, null); cacheCtl.used++; }
      return -2;
    }
    const res = deduce(cells, ded);
    if (res >= 0 && cacheCtl.used < cacheCtl.limit) {
      cache.set(key, Int8Array.from(ded));
      cacheCtl.used++;
    }
    return res;
  }
  return { prepare, deduce, deduceCached };
}

function solvePuzzle(W, H, rowClues, colClues, budget) {
  const cacheCtl = { used: 0, limit: 200000 };
  const rows = rowClues.map((c) => makeLine(W, c, cacheCtl));
  const cols = colClues.map((c) => makeLine(H, c, cacheCtl));
  const line = new Int8Array(Math.max(W, H));
  const ded = new Int8Array(Math.max(W, H));
  const N = W * H;

  // Propagate to a fixed point, seeded by dirty lines (null = all lines).
  // Returns -1 contradiction, 0 stuck, 1 solved. If collect is an array, the
  // indices this call decided are pushed onto it.
  function propagate(g, seedR, seedC, collect) {
    const rq = [], cq = [];
    const inR = new Uint8Array(H), inC = new Uint8Array(W);
    if (seedR === null) { for (let r = 0; r < H; r++) { rq.push(r); inR[r] = 1; } }
    else for (const r of seedR) if (!inR[r]) { rq.push(r); inR[r] = 1; }
    if (seedC === null) { for (let c = 0; c < W; c++) { cq.push(c); inC[c] = 1; } }
    else for (const c of seedC) if (!inC[c]) { cq.push(c); inC[c] = 1; }
    while (rq.length || cq.length) {
      while (rq.length) {
        const r = rq.pop(); inR[r] = 0;
        for (let c = 0; c < W; c++) line[c] = g[r * W + c];
        budget.solves++;
        const res = rows[r].deduceCached(line, ded);
        if (res < 0) return -1;
        if (res > 0) for (let c = 0; c < W; c++) {
          if (ded[c] && g[r * W + c] === 0) {
            g[r * W + c] = ded[c];
            if (collect) collect.push(r * W + c);
            if (!inC[c]) { cq.push(c); inC[c] = 1; }
          }
        }
      }
      while (cq.length) {
        const c = cq.pop(); inC[c] = 0;
        for (let r = 0; r < H; r++) line[r] = g[r * W + c];
        budget.solves++;
        const res = cols[c].deduceCached(line, ded);
        if (res < 0) return -1;
        if (res > 0) for (let r = 0; r < H; r++) {
          if (ded[r] && g[r * W + c] === 0) {
            g[r * W + c] = ded[r];
            if (collect) collect.push(r * W + c);
            if (!inR[r]) { rq.push(r); inR[r] = 1; }
          }
        }
      }
    }
    for (let i = 0; i < N; i++) if (g[i] === 0) return 0;
    return 1;
  }

  function probeState(g, idx, val) {
    if (budget.solves > budget.solveLimit) return null;
    const g2 = Int8Array.from(g);
    g2[idx] = val;
    const collect = [idx];
    const st = propagate(g2, [(idx / W) | 0], [idx % W], collect);
    if (st < 0) return null;
    return { g: g2, set: collect, solved: st === 1 };
  }

  function search(g0, atFixpoint) {
    let g = g0;
    for (;;) {
      if (budget.solves > budget.solveLimit) return null;
      if (!atFixpoint) {
        const st = propagate(g, null, null, null);
        if (st < 0) return null;
        if (st === 1) return g;
      }
      atFixpoint = false;
      const rowU = new Int32Array(H), colU = new Int32Array(W);
      const cells = [];
      for (let r = 0; r < H; r++) for (let c = 0; c < W; c++) {
        if (g[r * W + c] === 0) { rowU[r]++; colU[c]++; cells.push(r * W + c); }
      }
      if (!cells.length) return g;
      cells.sort((a, b) => {
        const ka = Math.min(rowU[(a / W) | 0], colU[a % W]);
        const kb = Math.min(rowU[(b / W) | 0], colU[b % W]);
        return ka - kb || a - b;
      });
      let adopted = null, consensus = null;
      let bestA = null, bestB = null, bestGain = -1;
      const round = cells.slice(0, 128);
      for (const idx of round) {
        if (budget.solves > budget.solveLimit) return null;
        const a = probeState(g, idx, 1);
        const b = probeState(g, idx, 2);
        if (a === null && b === null) return null;
        if (a === null) { adopted = b; break; }
        if (b === null) { adopted = a; break; }
        if (a.solved) return a.g;
        if (b.solved) return b.g;
        const bMap = new Map();
        for (const i of b.set) bMap.set(i, b.g[i]);
        let cons = null;
        for (const i of a.set) {
          if (i === idx) continue;
          if (bMap.get(i) === a.g[i] && g[i] === 0) {
            if (!cons) cons = [];
            cons.push(i, a.g[i]);
          }
        }
        if (cons) { consensus = cons; break; }
        const gain = a.set.length + b.set.length;
        if (gain > bestGain) { bestGain = gain; bestA = a; bestB = b; }
      }
      if (adopted) { g = adopted.g; atFixpoint = true; continue; }
      if (consensus) {
        const g2 = Int8Array.from(g);
        for (let i = 0; i < consensus.length; i += 2) g2[consensus[i]] = consensus[i + 1];
        g = g2;
        continue;
      }
      if (!bestA) return null;
      const r1 = search(bestA.g, true);
      if (r1) return r1;
      return search(bestB.g, true);
    }
  }

  const solved = search(new Int8Array(N), false);
  if (solved) return solved;
  // Budget exhausted: answer with the propagation fixed point, unknowns
  // empty — format-valid even when the search did not finish.
  const g = new Int8Array(N);
  propagate(g, null, null, null);
  for (let i = 0; i < N; i++) if (g[i] === 0) g[i] = 2;
  return g;
}

function parsePuzzle(text) {
  const lines = text.split('\n').map((s) => s.trim()).filter((s) => s.length > 0);
  const [W, H] = lines[0].split(' ').map(Number);
  const clue = (s) => (s === '0' ? [] : s.split(' ').map(Number));
  const rows = [], cols = [];
  for (let r = 0; r < H; r++) rows.push(clue(lines[1 + r]));
  for (let c = 0; c < W; c++) cols.push(clue(lines[1 + H + c]));
  return { W, H, rows, cols };
}

const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
// One shared work budget for the whole set (in line solves): the run's total
// work is bounded no matter which instances the set holds, and instances are
// answered in order, so cheap ones never starve the expensive ones.
const budget = { solves: 0, solveLimit: 0 };
const ids = readdirSync(I).sort();
const perInstance = (W, H) => (W * H <= 700 ? 60000 : W * H <= 2100 ? 340000 : 120000);
for (const id of ids) {
  const p = parsePuzzle(readFileSync(join(I, id, 'puzzle.txt'), 'utf8'));
  budget.solveLimit = budget.solves + Math.min(perInstance(p.W, p.H), 400000 - budget.solves);
  const g = solvePuzzle(p.W, p.H, p.rows, p.cols, budget);
  const out = [];
  for (let r = 0; r < p.H; r++) {
    let s = '';
    for (let c = 0; c < p.W; c++) s += g[r * p.W + c] === 1 ? '#' : '.';
    out.push(s);
  }
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), out.join('\n') + '\n');
}
