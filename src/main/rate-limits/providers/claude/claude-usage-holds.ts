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
import type { ClaudeRateLimitFetchOptions } from './claude-usage-fetch-options'
import { isSameClaudeUsageReset } from './claude-usage-window'

type Ep = 'base' | 'grant' | 'reset-post'
type Held = 'cached-429-hold' | 'cached-auth-or-400-hold'
type Live = 'network-dispatched' | 'cache-hit' | 'coalesced' | 'fresh-http-denial'
export type ClaudeUsageAdmissionOutcome = Live | Held
type HomeIn = { configDir?: string | null; runtime?: 'host' | 'wsl'; wslDistro?: string | null }
type Hold = { outcome: Held; error: OAuthUsageError; retryAtMs?: number }
type PostOut = 'rateLimited' | 'failed' | 'authError'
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
type Home = { rate: Rate; blk: Map<string, Blk>; res: number; resBlk: number }
const byHome = new Map<string, Home>()
let [nextRateExp, rand] = [Infinity, Math.random]
export const hashClaudeUsageToken = (t: string) => createHash('sha256').update(t).digest('hex')
export const getClaudeRateLimitSeq = (k: string) => byHome.get(k)?.rate?.seq ?? 0
export const setClaudeUsageAdmissionRandomForTests = (fn: (() => number) | null) =>
  void (rand = fn ?? Math.random)
const normP = (p: string) => path.posix.normalize(p).replace(/\/+$/, '') || '/'
export function resolveClaudeUsageHomeKey(i?: HomeIn): string {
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
  const win =
    /^(?:[A-Za-z]:[\\/]|\\\\[^\\/]+\\)/.test(raw) ||
    (process.platform === 'win32' && raw.startsWith('//'))
  const n = win ? path.win32.normalize(raw).replace(/\\/g, '/').replace(/\/+$/, '') || '/' : null
  return `host:${n ? (process.platform === 'win32' ? n.toLowerCase() : n) : normP(raw)}`
}
const cls = (s: number, m?: string): R => {
  const a: R = s === 403 && m?.includes('user:profile') ? 's' : m && /revoked/i.test(m) ? 'v' : 'a'
  return s === 429 ? 'r' : s === 400 ? 'u' : a
}
const mkE = (s: number, r: R, at?: number, t = Date.now()) =>
  new OAuthUsageError(CLAUDE_USAGE_MSG[r], s, s !== 400, at ? Math.max(1, at - t) : null)
export const sanitizeClaudeOAuthError = (e: OAuthUsageError) =>
  mkE(e.status, cls(e.status, e.message))
const capHold = () => ({ outcome: 'cached-auth-or-400-hold' as const, error: mkE(400, 'u') })
export const claudeCapacityHold = capHold
const syncHome = (k: string, h: Home, t = Date.now()) => {
  if (!h.res && !h.blk.size) {
    const drop = !h.rate || (!h.rate.n && h.rate.at <= t)
    void (drop ? byHome.delete(k) : h.rate!.at < nextRateExp && (nextRateExp = h.rate!.at))
  }
}
const prune = (t: number) => {
  if (byHome.size >= MAX_HOMES && t >= nextRateExp) {
    let min = Infinity
    const step = (v: Home, k: string) => {
      const at = !v.res && !v.blk.size ? (v.rate?.at ?? 0) : -1
      void (at >= 0 && (at <= t ? byHome.delete(k) : at < min && (min = at)))
    }
    void (byHome.forEach(step), (nextRateExp = min))
  }
}
export const checkClaudeRateLimitHold = (k: string, t = Date.now()) => {
  const r = byHome.get(k)?.rate
  return r && r.at > t ? { retryAtMs: r.at, message: CLAUDE_USAGE_MSG.r } : null
}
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
export function reserveClaudeHoldCapacity(k: string, d: string, ep: Ep, ex: boolean, now?: number) {
  const [t, hold] = [now ?? Date.now(), checkClaudeEndpointHold(k, d, ep, ex, now)]
  const h = hold ? undefined : byHome.get(k)
  const rp = ep === 'reset-post' && (h?.blk.has(`base\0${d}`) || h?.blk.has(`grant\0${d}`))
  const rBlk = !(h?.blk.has(d) || h?.blk.has(`${ep}\0${d}`) || rp)
  const full = !h ? (prune(t), byHome.size >= MAX_HOMES) : rBlk && h.blk.size + h.resBlk >= MAX_BLK
  if (hold || full) {
    return { ok: false as const, hold: hold ?? capHold() }
  }
  const home = h ?? { rate: null, blk: new Map(), res: 0, resBlk: 0 }
  let done = false
  void (!h && byHome.set(k, home), (home.res += 1), rBlk && (home.resBlk += 1))
  return {
    ok: true as const,
    release: () => {
      if (!done) {
        void ((done = true), (home.res -= 1), rBlk && (home.resBlk -= 1))
        void (byHome.get(k) === home && syncHome(k, home))
      }
    }
  }
}
export function reserveClaudeResetPostAdmission(i?: HomeIn, tok = '', t = Date.now()) {
  const [homeKey, tokenDigest] = [resolveClaudeUsageHomeKey(i), hashClaudeUsageToken(tok)]
  const r = reserveClaudeHoldCapacity(homeKey, tokenDigest, 'reset-post', true, t)
  const s = r.ok ? 0 : r.hold.error.status
  const outcome: PostOut = s === 429 ? 'rateLimited' : s === 400 ? 'failed' : 'authError'
  return r.ok
    ? { allowed: true as const, homeKey, tokenDigest, release: r.release }
    : { allowed: false as const, outcome }
}
type DenyOpt = { ra?: string | number | null; msg?: string; t?: number }
export function recordClaudeHttpDenialSync(k: string, d: string, ep: Ep, st: number, o?: DenyOpt) {
  if (![429, 401, 403].includes(st) && !(st === 400 && ep !== 'reset-post')) {
    return null
  }
  const [t, ra] = [o?.t ?? Date.now(), o?.ra]
  let h = byHome.get(k)
  if (!h && (prune(t), byHome.size < MAX_HOMES)) {
    byHome.set(k, (h = { rate: null, blk: new Map(), res: 0, resBlk: 0 }))
  }
  if (st === 429) {
    const n = Math.min((h?.rate?.n ?? 0) + 1, FLOORS.length)
    const p =
      typeof ra === 'number'
        ? Math.min(MAX_HOLD, ra > 0 && Number.isFinite(ra) ? Math.ceil(ra) : 0)
        : parseUsageRetryAfterMs(ra ?? null, t)
    const b = Math.max(p ?? 0, FLOORS[n - 1])
    const j = Math.floor(Math.min(1, Math.max(0, rand())) * Math.min(Math.floor(b * 0.2), 120_000))
    const at = Math.max(h?.rate?.at ?? 0, t + Math.min(MAX_HOLD, b + j))
    void (h && ((h.rate = { at, n, seq: (h.rate?.seq ?? 0) + 1 }), syncHome(k, h, t)))
    return { retryAtMs: at, enrich: (_m: string) => {} }
  }
  const s: 400 | 401 | 403 = st === 400 ? 400 : st === 401 ? 401 : 403
  void (h && s !== 400 && (h.blk.delete(`base\0${d}`), h.blk.delete(`grant\0${d}`)))
  const [e, bk]: [Blk, string] = [{ s, r: cls(s, o?.msg), at: t }, s === 400 ? `${ep}\0${d}` : d]
  void (h && (h.blk.has(bk) || h.blk.size < MAX_BLK) && h.blk.set(bk, e))
  return { enrich: (m: string) => void (s !== 400 && (e.r = cls(s, m))) }
}
export function recordClaudeResponseDenial(k: string, d: string, ep: Ep, res: Response) {
  const h = recordClaudeHttpDenialSync(k, d, ep, res.status, { ra: res.headers.get('retry-after') })
  return h
    ? createOAuthUsageError(res).then(
        (e) => h.enrich(e.message),
        () => {}
      )
    : Promise.resolve()
}
export const resetClaudeUsageHolds = () =>
  void (byHome.clear(), (nextRateExp = Infinity), (rand = Math.random))
export const clearClaudeBadRequestHold = (k: string, ep: 'base' | 'grant', d: string) =>
  ((h) => void (h?.blk.delete(`${ep}\0${d}`) && syncHome(k, h)))(byHome.get(k))
export const decayClaudeRateLimitStrike = (k: string, seq: number) =>
  ((h) => void (h?.rate?.seq === seq && h.rate.n > 0 && ((h.rate.n -= 1), syncHome(k, h))))(
    byHome.get(k)
  )
type Win = RateLimitWindow | null | undefined
const liveW = (x: Win, t: number) => !x?.resetsAt || x.resetsAt > t
const sameW = (n: Win, p: Win, t: number, z = false) => {
  const ok = n && p && liveW(p, t) && liveW(n, t) && n.usedPercent >= p.usedPercent
  const okZ = ok && (n.usedPercent > 0 || (z && p.usedPercent <= 0))
  return Boolean(
    okZ && (!p.resetsAt || !n.resetsAt || isSameClaudeUsageReset(n.resetsAt, p.resetsAt))
  )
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
          prev.every((pr, i) => !pr || (cur[i] ? sameW(cur[i], pr, t, true) : liveW(pr, t)))
}
