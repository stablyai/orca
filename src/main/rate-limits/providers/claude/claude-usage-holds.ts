import { createHash } from 'node:crypto'
import { homedir } from 'node:os'
import path from 'node:path'
import { isSameUsageSlot } from '../../../../shared/agent-usage/rate-limits/account-usage-observations'
import type {
  ProviderRateLimits,
  RateLimitWindow
} from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { parseUsageRetryAfterMs } from '../usage-retry-after'
import { createOAuthUsageError, OAuthUsageError } from './claude-oauth-usage-error'
import { isClaudeMissingScopeMessage } from './claude-usage-error-classification'
import type { ClaudeRateLimitFetchOptions } from './claude-usage-fetch-options'
import { isSameClaudeUsageReset } from './claude-usage-window'

type Ep = 'base' | 'grant' | 'reset-post'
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
type Hold = { outcome: Held; error: OAuthUsageError; retryAtMs?: number }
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
const WSL_UNC = /^(?:\\\\|\/\/)(?:wsl\.localhost|wsl\$)[\\/]+([^\\/]+)([\\/][\s\S]*)?$/i
export const CLAUDE_USAGE_MSG = {
  r: 'Claude usage is rate limited right now.',
  v: 'OAuth token revoked.',
  s: 'OAuth token is missing the required user:profile scope.',
  a: 'OAuth token rejected.',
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
export const clearClaudeUsageHomeHolds = (k: string) => {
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
export const setClaudeUsageAdmissionRandomForTests = (fn: (() => number) | null) =>
  void (rand = fn ?? Math.random)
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
  const a: R =
    s === 403 && m && isClaudeMissingScopeMessage(m) ? 's' : m && /revoked/i.test(m) ? 'v' : 'a'
  return s === 429 ? 'r' : s === 400 ? 'u' : a
}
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
export function checkClaudeEndpointHold(k: string, d: string, ep: Ep, ex: boolean, now?: number) {
  const [t, h] = [now ?? Date.now(), byHome.get(k)]
  const rAt = h?.rate && h.rate.at > t ? h.rate.at : 0
  const b = rAt ? null : (h?.blk.get(d) ?? h?.blk.get(`${ep}\0${d}`))
  return rAt
    ? { outcome: 'cached-429-hold' as const, error: mkE(429, 'r', rAt, t), retryAtMs: rAt }
    : b && (b.s !== 400 || !ex || t - b.at < REUSE_WINDOW_MS)
      ? { outcome: 'cached-auth-or-400-hold' as const, error: mkE(b.s, b.r) }
      : null
}
export const assertClaudeEndpointAllowed = (k: string, d: string, ep: Ep, exp: boolean) => {
  const h = checkClaudeEndpointHold(k, d, ep, exp)
  if (h) {
    throw new ClaudeAdmissionHeldError(h)
  }
}
const pickBk = (b: Map<string, Blk>, ep: Ep, d: string) => {
  const k1 = ep === 'reset-post' ? `base\0${d}` : `${ep}\0${d}`
  return b.has(k1) ? k1 : ep === 'reset-post' && b.has(`grant\0${d}`) ? `grant\0${d}` : null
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
export function reserveClaudeHoldCapacity(k: string, d: string, ep: Ep, ex: boolean, now?: number) {
  const [t, hold] = [now ?? Date.now(), checkClaudeEndpointHold(k, d, ep, ex, now)]
  const h = hold ? undefined : byHome.get(k)
  const k4 = h ? pickBk(h.blk, ep, d) : null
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
type DenyOpt = { ra?: string | number | null; msg?: string; t?: number }
export function recordClaudeHttpDenialSync(k: string, d: string, ep: Ep, st: number, o?: DenyOpt) {
  if (![429, 401, 403].includes(st) && !(st === 400 && ep !== 'reset-post')) {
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
    const b = Math.max(p ?? 0, FLOORS[n - 1])
    const j = Math.floor(Math.min(1, Math.max(0, rand())) * Math.min(Math.floor(b * 0.2), 120_000))
    const at = Math.max(h?.rate?.at ?? 0, t + Math.min(MAX_HOLD, b + j))
    void (h && ((h.rate = { at, n, seq: (h.rate?.seq ?? 0) + 1 }), syncHome(k, h, t)))
    return { retryAtMs: at, enrich: (_m: string) => {} }
  }
  const s: 400 | 401 | 403 = st === 400 ? 400 : st === 401 ? 401 : 403
  void (h && s !== 400 && (h.blk.delete(`base\0${d}`), h.blk.delete(`grant\0${d}`)))
  const [e, bk]: [Blk, string] = [{ s, r: cls(s, o?.msg), at: t }, s === 400 ? `${ep}\0${d}` : d]
  const m = h && (s !== 400 || !h.blk.has(d)) && (h.blk.has(bk) || h.blk.size < MAX_BLK) ? h : null
  void m?.blk.set(bk, e)
  return { enrich: (m: string) => void (s !== 400 && (e.r = cls(s, m))) }
}
export const recordClaudeResponseDenial = (k: string, d: string, ep: Ep, res: Response) => {
  const h = recordClaudeHttpDenialSync(k, d, ep, res.status, { ra: res.headers.get('retry-after') })
  const onE = (e: OAuthUsageError) => h!.enrich(e.message)
  return h ? createOAuthUsageError(res).then(onE, () => {}) : Promise.resolve()
}
export const resetClaudeUsageHolds = () =>
  void (byHome.clear(), (nextRateExp = Infinity), (rand = Math.random), (hostDenialSeq = 0))
export const clearClaudeBadRequestHold = (k: string, ep: 'base' | 'grant', d: string) => {
  const [h, bk] = [byHome.get(k), `${ep}\0${d}`]
  if (h?.blk.delete(bk)) {
    const keep = (h.b400?.get(bk) ?? 0) > 0 && !h.c400?.has(bk)
    void (keep && ((h.c400 ??= new Set()).add(bk), (h.resBlk += 1)), syncHome(k, h))
  }
}
export const decayClaudeRateLimitStrike = (k: string, seq: number, h = byHome.get(k)) =>
  void (h?.rate?.seq === seq && h.rate.n > 0 && ((h.rate.n -= 1), syncHome(k, h)))
type Win = RateLimitWindow | null | undefined
const liveW = (x: Win, t: number) => !x?.resetsAt || x.resetsAt > t
const futW = (x: Win, t: number) => Boolean(x?.resetsAt && x.resetsAt > t)
const sameW = (n: Win, p: Win, t: number, z = false) => {
  const ok = n && p && futW(p, t) && futW(n, t) && n.usedPercent >= p.usedPercent
  const rst = Boolean(n && p && isSameClaudeUsageReset(n.resetsAt, p.resetsAt))
  return Boolean(ok && (n.usedPercent > 0 || (z && p.usedPercent <= 0)) && rst)
}
const LIM = ['five_hour', 'seven_day', 'seven_day_overage_included']
type Elig = ClaudeRateLimitFetchOptions & { runtime?: 'host' | 'wsl'; authProvenance: string } & {
  readingAccount?: NonNullable<ClaudeRateLimitFetchOptions['authPreparation']>['readingAccount']
  now?: number
}
export const isClaudeResetGrantEligible = (base: ProviderRateLimits, o: Elig): boolean => {
  const [t, p] = [o.now ?? Date.now(), o.previousReading]
  const cur = [base.session, base.weekly, base.fableWeekly] as const
  const prev = [p?.session, p?.weekly, p?.fableWeekly] as const
  if (o.includeResetGrants === false || o.runtime === 'wsl') {
    return false
  }
  const high = o.explicit || cur.some((x) => x && x.usedPercent >= 90 && liveW(x, t))
  const [g, m] = [p?.status === 'ok' ? p.claudeResetGrants : null, p?.usageMetadata]
  const ok = g && o.readingAccount && isSameUsageSlot(m?.readingAccount, o.readingAccount)
  return high
    ? true
    : !ok || m?.authProvenance !== o.authProvenance
      ? false
      : g.exhausted.length
        ? g.exhausted.some((l) => ((i) => i >= 0 && sameW(cur[i], prev[i], t))(LIM.indexOf(l)))
        : g.atLimit === true &&
          cur.some((n, i) => sameW(n, prev[i], t)) &&
          prev.every((pr, i) => !pr || (cur[i] ? sameW(cur[i], pr, t, true) : futW(pr, t)))
}
