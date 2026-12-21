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

export type ClaudeUsageEndpoint = 'base' | 'grant' | 'reset-post'
type Ep = ClaudeUsageEndpoint
type Held = 'cached-429-hold' | 'cached-auth-or-400-hold'
type LiveOut = 'network-dispatched' | 'cache-hit' | 'coalesced' | 'fresh-http-denial'
export type ClaudeUsageAdmissionOutcome = LiveOut | Held
type HomeIn = { configDir?: string | null; runtime?: 'host' | 'wsl'; wslDistro?: string | null }
export type ClaudeUsageHomeInput = HomeIn
export class ClaudeAdmissionHeldError extends OAuthUsageError {
  readonly admissionOutcome: Held
  readonly retryAtMs?: number
  constructor(h: { error: OAuthUsageError; outcome: Held; retryAtMs?: number }) {
    super(h.error.message, h.error.status, h.error.status !== 400, h.error.retryAfterMs)
    this.admissionOutcome = h.outcome
    this.retryAtMs = h.retryAtMs
  }
}
export const REUSE_WINDOW_MS = 10_000
export const CACHE_RETENTION_MS = 60_000
export const MAX_HOME_SLOTS = 64
const MAX_HOMES = 2048
const MAX_BLK = 32
const FLOORS = [300_000, 900_000, 1_800_000, 3_600_000] as const
const MAX_HOLD = 86_400_000
const WSL_UNC = /^(?:\\\\|\/\/)(?:wsl\.localhost|wsl\$)[\\/]+([^\\/]+)([\\/][\s\S]*)?$/i
const MSG = {
  r: 'Claude usage is rate limited right now.',
  v: 'OAuth token revoked.',
  s: 'OAuth token is missing the required user:profile scope.',
  a: 'OAuth token rejected.',
  u: 'Claude usage is unavailable.'
} as const
type R = keyof typeof MSG
type Blk = { s: 400 | 401 | 403; r: R; at: number }
type Home = {
  rate: { at: number; n: number; seq: number } | null
  ovAt: number
  blk: Map<string, Blk>
  last?: [string, Blk]
}
const byHome = new Map<string, Home>()
let lastPrune = -1
let hostDenials = 0
let rand: () => number = Math.random
export const hashClaudeUsageToken = (t: string) => createHash('sha256').update(t).digest('hex')
export const getClaudeUsageHostDenialCount = () => hostDenials
export const getClaudeRateLimitSeq = (k: string) => byHome.get(k)?.rate?.seq ?? 0
export const setClaudeUsageAdmissionRandomForTests = (fn: (() => number) | null) =>
  void (rand = fn ?? Math.random)
const normP = (p: string) => path.posix.normalize(p).replace(/\/+$/, '') || '/'
export function resolveClaudeUsageHomeKey(i?: HomeIn): string {
  const raw = i?.configDir?.trim() ? i.configDir : path.join(homedir(), '.claude')
  const wsl = raw.match(WSL_UNC)
  if (wsl) {
    const d = wsl[1].toLowerCase()
    const g = normP((wsl[2] ?? '/').replace(/\\/g, '/'))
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
  const a = s === 403 && m?.includes('user:profile') ? 's' : m && /revoked/i.test(m) ? 'v' : 'a'
  return s === 429 ? 'r' : s === 400 ? 'u' : a
}
const mkE = (s: number, r: R, at?: number, t = Date.now()) =>
  new OAuthUsageError(MSG[r], s, s !== 400, at ? Math.max(1, at - t) : null)
const blkOf = (h: Home | undefined, k: string) =>
  h?.blk.get(k) ?? (h?.last?.[0] === k ? h.last[1] : undefined)
export const checkClaudeRateLimitHold = (k: string, t = Date.now()) => {
  const r = byHome.get(k)?.rate
  return r && r.at > t ? { retryAtMs: r.at, message: MSG.r } : null
}
export function checkClaudeEndpointHold(
  k: string,
  d: string,
  ep: Ep,
  exp: boolean,
  t = Date.now()
) {
  const h = byHome.get(k)
  const rAt = h?.rate && h.rate.at > t ? h.rate.at : 0
  const b = !rAt ? (blkOf(h, d) ?? blkOf(h, `${ep}\0${d}`)) : undefined
  const hit = b && (b.s !== 400 || !exp || t - b.at < REUSE_WINDOW_MS)
  const at = rAt || (!hit && h && h.ovAt > t ? h.ovAt : 0)
  return at
    ? { outcome: 'cached-429-hold' as const, error: mkE(429, 'r', at, t), retryAtMs: at }
    : hit
      ? { outcome: 'cached-auth-or-400-hold' as const, error: mkE(b.s, b.r) }
      : null
}
export function assertClaudeEndpointAllowed(k: string, d: string, ep: Ep, exp: boolean) {
  const h = checkClaudeEndpointHold(k, d, ep, exp)
  if (h) {
    throw new ClaudeAdmissionHeldError(h)
  }
}
export function checkClaudeResetPostAdmission(i?: HomeIn, tok = '', t = Date.now()) {
  const homeKey = resolveClaudeUsageHomeKey(i)
  const tokenDigest = hashClaudeUsageToken(tok)
  const h = checkClaudeEndpointHold(homeKey, tokenDigest, 'reset-post', true, t)
  const outcome =
    h?.outcome === 'cached-429-hold' ? ('rateLimited' as const) : ('authError' as const)
  return h ? { allowed: false as const, outcome } : { allowed: true as const, homeKey, tokenDigest }
}
const getHome = (key: string, t: number): Home => {
  let h = byHome.get(key)
  if (!h) {
    const dead = (v: Home) => (v.rate?.at ?? 0) <= t && v.ovAt <= t && !v.blk.size && !v.last
    void (
      byHome.size >= MAX_HOMES &&
      t > lastPrune &&
      ((lastPrune = t), byHome.forEach((v, k) => dead(v) && byHome.delete(k)))
    )
    void (byHome.size >= MAX_HOMES && byHome.delete(byHome.keys().next().value!))
    byHome.set(key, (h = { rate: null, ovAt: 0, blk: new Map() }))
  }
  return h
}
type RA = string | number | null | undefined
export function recordClaudeHttpDenialSync(
  k: string,
  d: string,
  ep: Ep,
  st: number,
  ra?: RA,
  msg?: string,
  t = Date.now()
) {
  if (![429, 401, 403].includes(st) && !(st === 400 && ep !== 'reset-post')) {
    return null
  }
  hostDenials += 1
  const h = getHome(k, t)
  if (st === 429) {
    const n = Math.min((h.rate?.n ?? 0) + 1, FLOORS.length)
    const num = typeof ra === 'number' && Number.isFinite(ra) && ra > 0 ? Math.ceil(ra) : 0
    const p =
      typeof ra === 'number' ? Math.min(MAX_HOLD, num) : parseUsageRetryAfterMs(ra ?? null, t)
    const b = Math.max(p ?? 0, FLOORS[n - 1])
    const j = Math.floor(Math.min(1, Math.max(0, rand())) * Math.min(Math.floor(b * 0.2), 120_000))
    const at = Math.max(h.rate?.at ?? 0, t + Math.min(MAX_HOLD, b + j))
    h.rate = { at, n, seq: (h.rate?.seq ?? 0) + 1 }
    return { retryAtMs: at, enrich: (_m: string) => {} }
  }
  const s: 400 | 401 | 403 = st === 400 ? 400 : st === 401 ? 401 : 403
  const e: Blk = { s, r: cls(s, msg), at: t }
  const bk = s === 400 ? `${ep}\0${d}` : d
  const drop = (v: Blk, id: string) =>
    v.s === 400 && t - v.at >= CACHE_RETENTION_MS && h.blk.delete(id)
  void (!h.blk.has(bk) && h.blk.size >= MAX_BLK && h.blk.forEach(drop))
  void (h.blk.has(bk) || h.blk.size < MAX_BLK
    ? h.blk.set(bk, e)
    : ((h.last = [bk, e]), (h.ovAt = Math.max(h.ovAt, t + FLOORS[0]))))
  return { enrich: (m: string) => void (s !== 400 && (e.r = cls(s, m))) }
}
export function recordClaudeResponseDenial(k: string, d: string, ep: Ep, res: Response) {
  const h = recordClaudeHttpDenialSync(k, d, ep, res.status, res.headers.get('retry-after'))
  const noop = () => {}
  return h ? createOAuthUsageError(res).then((e) => h.enrich(e.message), noop) : Promise.resolve()
}
export const resetClaudeUsageHolds = (k?: string) =>
  void (k
    ? byHome.delete(k)
    : (byHome.clear(), (lastPrune = -1), (hostDenials = 0), (rand = Math.random)))
export const clearClaudeBadRequestHold = (k: string, ep: 'base' | 'grant', d: string) =>
  ((h, bk) => void (h?.blk.delete(bk), h?.last?.[0] === bk && (h.last = undefined)))(
    byHome.get(k),
    `${ep}\0${d}`
  )
export const decayClaudeRateLimitStrike = (k: string, seq: number) =>
  ((h) => void (h && ((h.ovAt = 0), h.rate?.seq === seq && h.rate.n > 0 && (h.rate.n -= 1))))(
    byHome.get(k)
  )
type Win = RateLimitWindow | null | undefined
const liveW = (x: Win, t: number) => !x?.resetsAt || x.resetsAt > t
const sameW = (n: Win, p: Win, t: number, z = false) =>
  Boolean(
    n &&
    p &&
    liveW(p, t) &&
    liveW(n, t) &&
    n.usedPercent >= p.usedPercent &&
    (n.usedPercent > 0 || (z && p.usedPercent <= 0)) &&
    (p.resetsAt == null || n.resetsAt == null || isSameClaudeUsageReset(n.resetsAt, p.resetsAt))
  )
const idxLim = (l: string) =>
  l === 'five_hour' ? 0 : l === 'seven_day' ? 1 : l === 'seven_day_overage_included' ? 2 : -1
type ReadAcc = NonNullable<ClaudeRateLimitFetchOptions['authPreparation']>['readingAccount']
type EligOpts = Pick<
  ClaudeRateLimitFetchOptions,
  'includeResetGrants' | 'explicit' | 'previousReading'
> & {
  runtime?: 'host' | 'wsl'
  authProvenance: string
  readingAccount?: ReadAcc
  now?: number
}
export function isClaudeResetGrantEligible(base: ProviderRateLimits, o: EligOpts): boolean {
  const t = o.now ?? Date.now()
  if (o.includeResetGrants === false || o.runtime === 'wsl') {
    return false
  }
  const p = o.previousReading
  const w: [Win, Win][] = [
    [base.session, p?.session],
    [base.weekly, p?.weekly],
    [base.fableWeekly, p?.fableWeekly]
  ]
  if (o.explicit || w.some(([x]) => x && x.usedPercent >= 90 && liveW(x, t))) {
    return true
  }
  const g = p?.status === 'ok' ? p.claudeResetGrants : null
  const m = p?.usageMetadata
  const idOk = o.readingAccount && isSameUsageSlot(m?.readingAccount, o.readingAccount)
  if (!g || !idOk || !m?.authProvenance || m.authProvenance !== o.authProvenance) {
    return false
  }
  return g.exhausted.length
    ? g.exhausted.some((l) => idxLim(l) >= 0 && sameW(...w[idxLim(l)], t))
    : g.atLimit === true &&
        w.some(([n, pr]) => sameW(n, pr, t)) &&
        w.every(([n, pr]) => !pr || (n ? sameW(n, pr, t, true) : liveW(pr, t)))
}
