import { createHash } from 'node:crypto'
import { homedir } from 'node:os'
import path from 'node:path'
import { parseUsageRetryAfterMs } from '../usage-retry-after'
import { CLAUDE_NO_SUBSCRIPTION_MESSAGE, OAuthUsageError } from './claude-oauth-usage-error'

type Held = 'cached-429-hold' | 'cached-auth-or-400-hold'
type Live =
  | 'network-dispatched'
  | 'cache-hit'
  | 'coalesced'
  | 'fresh-http-denial'
  | 'pre-dispatch-error'
export type ClaudeUsageAdmissionOutcome = Live | Held
type HIn = { configDir?: string | null; runtime?: 'host' | 'wsl'; wslDistro?: string | null }
export type ClaudeHomeIn = HIn
type Hold = { outcome: Held; error: OAuthUsageError; retryAtMs?: number; refusedAt?: number }
export class ClaudeDispatchCancelledError extends Error {
  constructor() {
    super('Claude usage dispatch cancelled before send')
  }
}
export class ClaudeAdmissionHeldError extends OAuthUsageError {
  readonly admissionOutcome: Held
  readonly retryAtMs?: number
  constructor(h: Hold) {
    super(h.error.message, h.error.status, h.error.status !== 400, h.error.retryAfterMs)
    void ((this.admissionOutcome = h.outcome), (this.retryAtMs = h.retryAtMs))
  }
}
export const [REUSE_WINDOW_MS, CACHE_RETENTION_MS, MAX_HOME_SLOTS] = [10_000, 60_000, 64]
const [MAX_HOMES, MAX_BLK, MAX_HOLD] = [2048, 64, 86_400_000]
const FLOORS = [300_000, 900_000, 1_800_000, 3_600_000] as const
export const MAX_RATE_LIMIT_STRIKES = FLOORS.length
const WSL_UNC = /^(?:\\\\|\/\/)(?:wsl\.localhost|wsl\$)[\\/]+([^\\/]+)([\\/][\s\S]*)?$/i
export const CLAUDE_USAGE_MSG = {
  r: 'Claude usage is rate limited right now.',
  v: 'OAuth token revoked.',
  s: 'OAuth token is missing the required user:profile scope.',
  a: 'OAuth token rejected.',
  n: CLAUDE_NO_SUBSCRIPTION_MESSAGE,
  u: 'Claude usage is unavailable.'
} as const
type R = keyof typeof CLAUDE_USAGE_MSG
type Blk = { s: 400 | 401 | 403; r: R; at: number }
type Rate = { at: number; n: number; seq: number } | null
type B4 = { b400?: Map<string, number>; c400?: Set<string> }
type Home = B4 & { rate: Rate; blk: Map<string, Blk>; res: number; resBlk: number }
const byHome = new Map<string, Home>()
let [nextRateExp, rand, hostDenialSeq] = [Infinity, Math.random, 0]
export const hashClaudeUsageToken = (t: string) => createHash('sha256').update(t).digest('hex')
export const getClaudeRateLimitSeq = (k: string) => byHome.get(k)?.rate?.seq ?? 0
export const getClaudeUsageHostDenialSeq = () => hostDenialSeq
const clearClaudeUsageHomeHolds = (k: string) => {
  const h = byHome.get(k)
  if (h) {
    void ((h.rate = null), h.blk.clear(), syncHome(k, h))
  }
}
export function clearUnsharedClaudeHomeHolds<T>(
  removed: T,
  others: readonly T[],
  toHome: (item: T) => ClaudeHomeIn,
  systemDirs: readonly (string | undefined)[] = []
): void {
  const h = toHome(removed)
  const k = h.configDir ? resolveClaudeUsageHomeKey(h) : null
  const hit = (x: ClaudeHomeIn) => Boolean(x.configDir && resolveClaudeUsageHomeKey(x) === k)
  if (
    k &&
    !systemDirs.some((d) => Boolean(d && hit({ configDir: d }))) &&
    !others.some((o) => hit(toHome(o)))
  ) {
    clearClaudeUsageHomeHolds(k)
  }
}
const normP = (p: string) => path.posix.normalize(p).replace(/\/+$/, '') || '/'
export function resolveClaudeUsageHomeKey(i?: ClaudeHomeIn): string {
  const raw = i?.configDir?.trim() ? i.configDir : path.join(homedir(), '.claude')
  const wsl = raw.match(WSL_UNC)
  if (wsl) {
    const [d, g] = [wsl[1].toLowerCase(), normP((wsl[2] ?? '/').replace(/\\/g, '/'))]
    const wd = (i?.wslDistro?.trim() || d).toLowerCase()
    return i?.runtime === 'wsl' ? `wsl:${wd}:${g}` : `host://wsl/${d}${g === '/' ? '' : g}`
  }
  if (i?.runtime === 'wsl') {
    return `wsl:${(i.wslDistro ?? '').trim().toLowerCase()}:${normP(raw)}`
  }
  const win = /^(?:[A-Za-z]:[\\/]|\\\\[^\\/]+\\)/.test(raw)
  const isWin = win || (process.platform === 'win32' && raw.startsWith('//'))
  const n = isWin ? path.win32.normalize(raw).replace(/\\/g, '/').replace(/\/+$/, '') || '/' : null
  return `host:${n ? (process.platform === 'win32' ? n.toLowerCase() : n) : normP(raw)}`
}
const cls = (s: number, m?: string): R => {
  const a: R = s === 403 && m?.includes('user:profile') ? 's' : m && /revoked/i.test(m) ? 'v' : 'a'
  return s === 429 ? 'r' : s === 400 ? 'u' : m === CLAUDE_USAGE_MSG.n ? 'n' : a
}
// Paying brings a plan back on the same token, so a refresh asks again, and any read does a day later.
const holds = (b: Blk, ex: boolean, t: number) =>
  t - b.at < REUSE_WINDOW_MS || (b.r === 'n' ? !ex && t - b.at < MAX_HOLD : b.s !== 400 || !ex)
const mkE = (s: number, r: R, at?: number, t = Date.now()) =>
  new OAuthUsageError(CLAUDE_USAGE_MSG[r], s, s !== 400, at ? Math.max(1, at - t) : null)
const capHold = () => ({ outcome: 'cached-auth-or-400-hold' as const, error: mkE(400, 'u') })
export const claudeCapacityHold = capHold
const syncHome = (k: string, h: Home, t = Date.now()) => {
  if (!h.res && !h.blk.size) {
    const r = h.rate
    void (!r || (!r.n && r.at <= t) ? byHome.delete(k) : r.at < nextRateExp && (nextRateExp = r.at))
  }
}
const prune = (t: number) => {
  if (byHome.size < MAX_HOMES || t < nextRateExp) {
    return
  }
  let min = Infinity
  byHome.forEach((v, k) => {
    const at = !v.res && !v.blk.size ? (v.rate?.at ?? 0) : -1
    void (at >= 0 && (at <= t ? byHome.delete(k) : at < min && (min = at)))
  })
  nextRateExp = min
}
export const checkClaudeRateLimitHold = (k: string, t = Date.now(), r = byHome.get(k)?.rate) =>
  r && r.at > t ? { retryAtMs: r.at, message: CLAUDE_USAGE_MSG.r } : null
const badRequestKey = (d: string) => `base\0${d}`
export function checkClaudeEndpointHold(k: string, d: string, ex: boolean, now?: number) {
  const [t, h] = [now ?? Date.now(), byHome.get(k)]
  const rAt = h?.rate && h.rate.at > t ? h.rate.at : 0
  const b = rAt ? null : (h?.blk.get(d) ?? h?.blk.get(badRequestKey(d)))
  return rAt
    ? { outcome: 'cached-429-hold' as const, error: mkE(429, 'r', rAt, t), retryAtMs: rAt }
    : b && holds(b, ex, t)
      ? { outcome: 'cached-auth-or-400-hold' as const, error: mkE(b.s, b.r), refusedAt: b.at }
      : null
}
export const assertClaudeEndpointAllowed = (k: string, d: string, exp: boolean) => {
  const h = checkClaudeEndpointHold(k, d, exp)
  if (h) {
    throw new ClaudeAdmissionHeldError(h)
  }
}
const mkHome = (): Home => ({ rate: null, blk: new Map(), res: 0, resBlk: 0 })
/** Rejected tokens never expire here, so without this a long-lived host locks out every later login. */
const evictOldestBlk = (h: Home) => {
  let oldest: [string, Blk] | null = null
  for (const entry of h.blk) {
    oldest = !oldest || entry[1].at < oldest[1].at ? entry : oldest
  }
  void (oldest && h.blk.delete(oldest[0]))
}
export function reserveClaudeHoldCapacity(k: string, d: string, ex: boolean, now?: number) {
  const [t, hold] = [now ?? Date.now(), checkClaudeEndpointHold(k, d, ex, now)]
  const h = hold ? undefined : byHome.get(k)
  const k4 = h?.blk.has(badRequestKey(d)) ? badRequestKey(d) : null
  // In-flight reads may own a block, so only an idle home gives one up.
  void (h && !k4 && !h.res && h.blk.size >= MAX_BLK && evictOldestBlk(h))
  const full = !h ? (prune(t), byHome.size >= MAX_HOMES) : !k4 && h.blk.size + h.resBlk >= MAX_BLK
  if (hold || full) {
    return { ok: false as const, hold: hold ?? capHold() }
  }
  const home = h ?? mkHome()
  let done = false
  const add4 = () => ((home.b400 ??= new Map()), home.b400.set(k4!, (home.b400.get(k4!) ?? 0) + 1))
  void (!h && byHome.set(k, home), (home.res += 1), k4 ? add4() : (home.resBlk += 1))
  const dec = () => void (home.resBlk = Math.max(0, home.resBlk - 1))
  const rel = () => {
    const n = k4 ? (home.b400?.get(k4) ?? 1) - 1 : -1
    const d4 = () => (home.b400?.delete(k4!), home.c400?.delete(k4!) && dec())
    void (n > 0 ? home.b400!.set(k4!, n) : k4 ? d4() : dec())
  }
  const release = () => {
    if (!done) {
      void ((done = true), (home.res -= 1), rel(), byHome.get(k) === home && syncHome(k, home))
    }
  }
  return { ok: true as const, release }
}
export const claudeRateLimitWaitMs = (strikes: number, retryAfterMs = 0) => {
  const b = Math.max(retryAfterMs, FLOORS[strikes - 1])
  const j = Math.floor(Math.min(1, Math.max(0, rand())) * Math.min(Math.floor(b * 0.2), 120_000))
  return Math.min(MAX_HOLD, b + j)
}
type DenyOpt = { ra?: string | number | null; msg?: string; t?: number }
export function recordClaudeHttpDenialSync(k: string, d: string, st: number, o?: DenyOpt) {
  if (![429, 401, 403, 400].includes(st)) {
    return null
  }
  hostDenialSeq += 1
  const [t, ra] = [o?.t ?? Date.now(), o?.ra]
  let h = byHome.get(k)
  if (!h && (prune(t), byHome.size < MAX_HOMES)) {
    byHome.set(k, (h = mkHome()))
  }
  if (st === 429) {
    const n = Math.min((h?.rate?.n ?? 0) + 1, FLOORS.length)
    const num = (x: number) => Math.min(MAX_HOLD, x > 0 && Number.isFinite(x) ? Math.ceil(x) : 0)
    const p = typeof ra === 'number' ? num(ra) : parseUsageRetryAfterMs(ra ?? null, t)
    const at = Math.max(h?.rate?.at ?? 0, t + claudeRateLimitWaitMs(n, p ?? 0))
    void (h && ((h.rate = { at, n, seq: (h.rate?.seq ?? 0) + 1 }), syncHome(k, h, t)))
    return { retryAtMs: at, strikes: n, enrich: (_m: string) => {} }
  }
  const s: 400 | 401 | 403 = st === 400 ? 400 : st === 401 ? 401 : 403
  void (h && s !== 400 && h.blk.delete(badRequestKey(d)))
  const [e, bk]: [Blk, string] = [{ s, r: cls(s, o?.msg), at: t }, s === 400 ? badRequestKey(d) : d]
  const m = h && (s !== 400 || !h.blk.has(d)) && (h.blk.has(bk) || h.blk.size < MAX_BLK) ? h : null
  void m?.blk.set(bk, e)
  return { enrich: (m: string) => void (s !== 400 && (e.r = cls(s, m))) }
}
export const resetClaudeUsageHolds = () =>
  void (byHome.clear(), (nextRateExp = Infinity), (rand = Math.random), (hostDenialSeq = 0))
export const clearClaudeRetriedHold = (k: string, d: string) => {
  const [h, bk] = [byHome.get(k), badRequestKey(d)]
  void (h?.blk.get(d)?.r === 'n' && h.blk.delete(d))
  if (h?.blk.delete(bk)) {
    const keep = (h.b400?.get(bk) ?? 0) > 0 && !h.c400?.has(bk)
    void (keep && ((h.c400 ??= new Set()).add(bk), (h.resBlk += 1)), syncHome(k, h))
  }
}
/** Usage Claude reported after a no-plan answer outdates it, so the next read asks again. */
export const clearOutdatedNoPlanHolds = (k: string, reportedAt: number, h = byHome.get(k)) => {
  h?.blk.forEach((b, d) => void (b.r === 'n' && b.at < reportedAt && h.blk.delete(d)))
  void (h && syncHome(k, h))
}
export const decayClaudeRateLimitStrike = (k: string, seq: number, h = byHome.get(k)) =>
  void (h?.rate?.seq === seq && h.rate.n > 0 && ((h.rate.n -= 1), syncHome(k, h)))
