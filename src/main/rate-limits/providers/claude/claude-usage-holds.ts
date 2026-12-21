import { createHash } from 'node:crypto'
import { homedir } from 'node:os'
import path from 'node:path'
import { claudeConfigFolderKey } from '../../../../shared/agent-accounts/claude/claude-pane-account-folder'
import { isSameUsageSlot } from '../../../../shared/agent-usage/rate-limits/account-usage-observations'
import type {
  ProviderRateLimits,
  RateLimitWindow,
  UsageReadingAccount
} from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { isCaseInsensitiveRuntimeRoot } from '../../../../shared/file-access/cross-platform-path'
import { parseUsageRetryAfterMs } from '../usage-retry-after'
import { createOAuthUsageError, OAuthUsageError } from './claude-oauth-usage-error'

export type ClaudeUsageEndpoint = 'base' | 'grant' | 'reset-post'
export type ClaudeUsageAdmissionOutcome =
  | 'network-dispatched'
  | 'cache-hit'
  | 'coalesced'
  | 'cached-429-hold'
  | 'cached-auth-or-400-hold'
  | 'fresh-http-denial'
export type ClaudeUsageHomeInput = {
  configDir?: string | null
  runtime?: 'host' | 'wsl'
  wslDistro?: string | null
}
export class ClaudeAdmissionHeldError extends OAuthUsageError {
  constructor(
    msg: string,
    status: number,
    readonly admissionOutcome: 'cached-429-hold' | 'cached-auth-or-400-hold',
    readonly retryAtMs?: number
  ) {
    super(msg, status, status !== 400, retryAtMs ? Math.max(1, retryAtMs - Date.now()) : null)
  }
}

export const REUSE_WINDOW_MS = 10_000
export const CACHE_RETENTION_MS = 60_000
export const MAX_HOME_SLOTS = 64
const FLOORS = [300_000, 900_000, 1_800_000, 3_600_000] as const
const MAX_HOLD = 86_400_000

type RateHold = { retryAtMs: number; message: string }
type BlockedEntry = { status: 400 | 401 | 403; message: string; recordedAt: number }
type HomeHolds = { rateLimit: RateHold | null; strikes: number; blocked: Map<string, BlockedEntry> }

const byHome = new Map<string, HomeHolds>()
let overflow: { hold: RateHold | null; strikes: number } = { hold: null, strikes: 0 }
let hostDenials = 0
let randomFn: () => number = Math.random

export function resolveClaudeUsageHomeKey(input?: ClaudeUsageHomeInput): string {
  const raw = input?.configDir?.trim() || path.join(homedir(), '.claude')
  const isWsl = input?.runtime === 'wsl'
  const folded = claudeConfigFolderKey(raw) || raw
  const foldWin = !isWsl && process.platform === 'win32' && isCaseInsensitiveRuntimeRoot(raw)
  const dir = foldWin ? folded.toLowerCase() : folded
  return isWsl ? `wsl:${(input?.wslDistro ?? '').trim().toLowerCase()}:${dir}` : `host:${dir}`
}

export const hashClaudeUsageToken = (t: string) => createHash('sha256').update(t).digest('hex')
export const getClaudeUsageHostDenialCount = () => hostDenials

function getHolds(key: string, now: number): HomeHolds | null {
  if (byHome.has(key)) {
    return byHome.get(key)!
  }
  if (byHome.size >= MAX_HOME_SLOTS) {
    for (const [k, v] of byHome) {
      if ((v.rateLimit?.retryAtMs ?? 0) <= now && !v.blocked.size) {
        byHome.delete(k)
      }
    }
    if (byHome.size >= MAX_HOME_SLOTS) {
      return null
    }
  }
  const h: HomeHolds = { rateLimit: null, strikes: 0, blocked: new Map() }
  byHome.set(key, h)
  return h
}

function holdUntil(
  prev: number,
  strikes: number,
  ra: string | number | null | undefined,
  now: number
) {
  const floor = FLOORS[Math.min(Math.max(1, strikes) - 1, FLOORS.length - 1)]
  const parsed =
    typeof ra === 'number'
      ? Number.isFinite(ra) && ra > 0
        ? Math.min(MAX_HOLD, Math.ceil(ra))
        : 0
      : (parseUsageRetryAfterMs(ra ?? null, now) ?? 0)
  const base = Math.max(parsed, floor)
  const cap = Math.min(Math.floor(base * 0.2), 120_000)
  const jitter = Math.floor(Math.min(1, Math.max(0, randomFn())) * cap)
  return Math.max(prev, now + Math.min(MAX_HOLD, base + jitter))
}

const mkErr = (s: number, m: string, at?: number, now = Date.now()) =>
  new OAuthUsageError(m, s, s !== 400, at ? Math.max(1, at - now) : null)

export function checkClaudeRateLimitHold(key: string, now = Date.now()): RateHold | null {
  const active = byHome.has(key) ? byHome.get(key)!.rateLimit : overflow.hold
  return active && active.retryAtMs > now ? active : null
}

export function checkClaudeEndpointHold(
  key: string,
  digest: string,
  ep: 'base' | 'grant',
  explicit: boolean,
  now = Date.now()
) {
  const rate = checkClaudeRateLimitHold(key, now)
  if (rate) {
    return {
      outcome: 'cached-429-hold' as const,
      error: mkErr(429, rate.message, rate.retryAtMs, now),
      retryAtMs: rate.retryAtMs
    }
  }
  const h = byHome.get(key)
  const auth = h?.blocked.get(digest)
  const bad = auth ? undefined : h?.blocked.get(`${ep}\0${digest}`)
  const err = auth
    ? mkErr(auth.status, auth.message)
    : bad && (!explicit || now - bad.recordedAt < REUSE_WINDOW_MS)
      ? mkErr(400, bad.message)
      : null
  return err ? { outcome: 'cached-auth-or-400-hold' as const, error: err } : null
}

export function checkClaudeResetPostAdmission(
  input?: ClaudeUsageHomeInput,
  token = '',
  now = Date.now()
) {
  const homeKey = resolveClaudeUsageHomeKey(input)
  const tokenDigest = hashClaudeUsageToken(token)
  return checkClaudeRateLimitHold(homeKey, now)
    ? { allowed: false as const, outcome: 'rateLimited' as const }
    : byHome.get(homeKey)?.blocked.has(tokenDigest)
      ? { allowed: false as const, outcome: 'authError' as const }
      : { allowed: true as const, homeKey, tokenDigest }
}

export function assertClaudeResetPostAllowed(
  input: ClaudeUsageHomeInput | undefined,
  token: string
) {
  const r = checkClaudeResetPostAdmission(input, token)
  if (!r.allowed) {
    const is429 = r.outcome === 'rateLimited'
    const outcome = is429 ? 'cached-429-hold' : 'cached-auth-or-400-hold'
    throw new ClaudeAdmissionHeldError(r.outcome, is429 ? 429 : 401, outcome)
  }
}

export function recordClaudeHttpDenialSync(
  key: string,
  digest: string,
  ep: ClaudeUsageEndpoint,
  status: number,
  ra?: string | number | null,
  msg?: string,
  now = Date.now()
): { retryAtMs?: number; enrich: (m: string) => void } | null {
  if (![429, 401, 403].includes(status) && !(status === 400 && ep !== 'reset-post')) {
    return null
  }
  hostDenials += 1
  const h = getHolds(key, now)
  const enrich = (t: { message: string }) => (m: string) => void (m && (t.message = m))
  if (status === 429) {
    const strikes = Math.min((h ? h.strikes : overflow.strikes) + 1, FLOORS.length)
    const prev = (h ? h.rateLimit?.retryAtMs : overflow.hold?.retryAtMs) ?? 0
    const retryAtMs = holdUntil(prev, strikes, ra, now)
    const hold: RateHold = { retryAtMs, message: msg || 'Claude usage is rate limited right now.' }
    if (h) {
      h.strikes = strikes
      h.rateLimit = hold
    } else {
      overflow = { hold, strikes }
    }
    return { retryAtMs, enrich: enrich(hold) }
  }
  const st: 400 | 401 | 403 = status === 400 ? 400 : status === 401 ? 401 : 403
  const entry: BlockedEntry = {
    status: st,
    message: msg || `OAuth API returned ${status}`,
    recordedAt: now
  }
  if (h) {
    const k = st === 400 ? `${ep}\0${digest}` : digest
    if (!h.blocked.has(k) && h.blocked.size >= 32) {
      h.blocked.delete(h.blocked.keys().next().value!)
    }
    h.blocked.set(k, entry)
  }
  return { enrich: enrich(entry) }
}

export function recordClaudeResponseDenial(
  key: string,
  digest: string,
  ep: ClaudeUsageEndpoint,
  res: Response
) {
  const h = recordClaudeHttpDenialSync(key, digest, ep, res.status, res.headers.get('retry-after'))
  return h
    ? createOAuthUsageError(res).then(
        (e) => h.enrich(e.message),
        () => {}
      )
    : Promise.resolve()
}

export function resetClaudeUsageHolds(homeKey?: string): void {
  if (homeKey) {
    byHome.delete(homeKey)
    return
  }
  byHome.clear()
  overflow = { hold: null, strikes: 0 }
  hostDenials = 0
  randomFn = Math.random
}
export const clearClaudeBadRequestHold = (k: string, ep: 'base' | 'grant', d: string) =>
  void byHome.get(k)?.blocked.delete(`${ep}\0${d}`)
export const decayClaudeRateLimitStrike = (k: string) => {
  const h = byHome.get(k)
  if (h && h.strikes > 0) {
    h.strikes -= 1
  }
}
export const setClaudeUsageAdmissionRandomForTests = (fn: (() => number) | null) =>
  void (randomFn = fn ?? Math.random)

type Win = RateLimitWindow | null | undefined
type GrantEligOpts = {
  includeResetGrants?: boolean
  runtime?: 'host' | 'wsl'
  explicit?: boolean
  authProvenance: string
  readingAccount?: UsageReadingAccount
  previousReading?: ProviderRateLimits | null
  now?: number
}
const urgent = (w: Win, now: number) =>
  w != null && w.usedPercent >= 90 && (w.resetsAt == null || w.resetsAt > now)
const didReset = (n: Win, p: Win, now: number): boolean =>
  !n
    ? Boolean(p?.resetsAt && p.resetsAt <= now)
    : (n.resetsAt != null && n.resetsAt <= now) ||
      (n.usedPercent <= 0 && (!p || p.usedPercent > 0)) ||
      Boolean(
        p &&
        (n.usedPercent < p.usedPercent ||
          (p.resetsAt != null && n.resetsAt != null && n.resetsAt > p.resetsAt + 60_000))
      )

export function isClaudeResetGrantEligible(base: ProviderRateLimits, o: GrantEligOpts): boolean {
  const now = o.now ?? Date.now()
  if (o.includeResetGrants === false || o.runtime === 'wsl') {
    return false
  }
  const prev = o.previousReading
  const wins: [Win, Win][] = [
    [base.session, prev?.session],
    [base.weekly, prev?.weekly],
    [base.fableWeekly, prev?.fableWeekly]
  ]
  if (o.explicit === true || wins.some(([w]) => urgent(w, now))) {
    return true
  }
  const g = prev?.status === 'ok' ? prev.claudeResetGrants : null
  const m = prev?.usageMetadata
  if (
    !prev ||
    !g ||
    (o.readingAccount && !isSameUsageSlot(m?.readingAccount, o.readingAccount)) ||
    (m?.authProvenance && m.authProvenance !== o.authProvenance)
  ) {
    return false
  }
  const idx = (l: string) => (l === 'five_hour' ? 0 : l === 'seven_day_overage_included' ? 2 : 1)
  return g.exhausted.length
    ? g.exhausted.some((l) => !didReset(...wins[idx(l)], now))
    : g.atLimit === true && wins.every(([n, p]) => !didReset(n, p, now))
}
