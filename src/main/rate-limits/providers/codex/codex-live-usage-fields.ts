import type {
  ProviderRateLimits,
  RateLimitWindow
} from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { withoutResetWindows } from '../../service/service-result-policy'
import {
  classifyCodexRateLimitWindows,
  CODEX_MONTHLY_WINDOW_MINUTES,
  CODEX_SESSION_WINDOW_MINUTES,
  CODEX_WEEKLY_WINDOW_MINUTES,
  type CodexAccountRateLimits,
  type CodexRateWindowSnapshot
} from './codex-rate-limit-window-classification'
import { mapCodexCredits } from './codex-credit-balance'
import { mapCodexRateLimitWindow } from './codex-rate-limit-window-mapper'
import {
  mapRpcRateLimitResetCredits,
  type RpcRateLimitResetCredits
} from './codex-reset-credit-client'

const SAME_RESET_MS = 60 * 1000
const FIELDS = [
  'session',
  'weekly',
  'monthly',
  'extraUsage',
  'planType',
  'rateLimitResetCredits'
] as const
export type CodexFieldObservedAt = Partial<Record<(typeof FIELDS)[number], number>>
type LazyWin = { usedPercent: number; resetsAt: number | null; build: () => RateLimitWindow | null }
type Src =
  | { kind: 'live'; raw: CodexAccountRateLimits; resetCredits?: RpcRateLimitResetCredits }
  | { kind: 'fetch'; fresh: ProviderRateLimits }

const sameReset = (a: number | null, b: number | null) =>
  a === null || b === null ? a === b : Math.abs(a - b) <= SAME_RESET_MS

export const isSameWindow = (
  a: Pick<RateLimitWindow, 'usedPercent' | 'resetsAt'> | null,
  b: Pick<RateLimitWindow, 'usedPercent' | 'resetsAt'> | null
) => (a && b ? a.usedPercent === b.usedPercent && sameReset(a.resetsAt, b.resetsAt) : a === b)

export const usablePlan = (p: string | null | undefined) =>
  typeof p === 'string' && p.length > 0 && p !== 'unknown' ? p : undefined

const staleWin = (cur: RateLimitWindow, next: LazyWin, now: number) =>
  !(cur.resetsAt !== null && cur.resetsAt <= now) &&
  ((cur.resetsAt !== null &&
    (next.resetsAt === null || next.resetsAt < cur.resetsAt - SAME_RESET_MS)) ||
    (sameReset(cur.resetsAt, next.resetsAt) && next.usedPercent < cur.usedPercent))

function lazyWin(raw: CodexRateWindowSnapshot | null | undefined, mins: number): LazyWin | null {
  if (!raw || typeof raw.usedPercent !== 'number' || !Number.isFinite(raw.usedPercent)) {
    return null
  }
  const ms =
    typeof raw.resetsAt === 'number' && Number.isFinite(raw.resetsAt) && raw.resetsAt > 0
      ? raw.resetsAt * 1000
      : null
  return {
    usedPercent: Math.min(100, Math.max(0, raw.usedPercent)),
    resetsAt: ms !== null && Number.isFinite(ms) ? ms : null,
    build: () => mapCodexRateLimitWindow(raw, mins)
  }
}

const wrapWin = (w: RateLimitWindow | null | undefined): LazyWin | null =>
  w ? { usedPercent: w.usedPercent, resetsAt: w.resetsAt, build: () => w } : null

function fieldObs(
  r: ProviderRateLimits | null,
  t: CodexFieldObservedAt | undefined,
  f: keyof CodexFieldObservedAt
) {
  if (t?.[f] !== undefined) {
    return t[f]
  }
  if (!r || (r.status !== 'ok' && r.status !== 'error')) {
    return undefined
  }
  const ok =
    f === 'planType'
      ? usablePlan(r.planType) !== undefined
      : f === 'rateLimitResetCredits'
        ? r.rateLimitResetCredits !== undefined
        : (r[f] ?? null) !== null
  return ok ? r.updatedAt : undefined
}

export function stampReadingFields(r: ProviderRateLimits, at: number): CodexFieldObservedAt {
  const out: CodexFieldObservedAt = {}
  for (const f of FIELDS) {
    if (fieldObs(r, undefined, f) !== undefined) {
      out[f] = at
    }
  }
  return out
}

export const hasNewerObservedField = (obs: CodexFieldObservedAt | undefined, than: number) =>
  Boolean(obs && Object.values(obs).some((v) => v !== undefined && v > than))

function unpack(src: Src) {
  if (src.kind === 'fetch') {
    const f = src.fresh
    return {
      session: wrapWin(f.session),
      weekly: wrapWin(f.weekly),
      monthly: wrapWin(f.monthly),
      hasCredits: f.extraUsage !== undefined,
      extraUsage: f.extraUsage ?? null,
      planType: f.planType,
      reset: f.rateLimitResetCredits,
      allowDecrease: true
    }
  }
  const c = classifyCodexRateLimitWindows(src.raw)
  const ind = src.raw.individualLimit
  const indWin =
    typeof ind?.remainingPercent === 'number' && Number.isFinite(ind.remainingPercent)
      ? { usedPercent: 100 - ind.remainingPercent, resetsAt: ind.resetsAt }
      : null
  return {
    session: lazyWin(c.session, CODEX_SESSION_WINDOW_MINUTES),
    weekly: lazyWin(c.weekly, CODEX_WEEKLY_WINDOW_MINUTES),
    monthly: lazyWin(indWin, CODEX_MONTHLY_WINDOW_MINUTES),
    hasCredits: typeof src.raw.credits === 'object' && src.raw.credits !== null,
    extraUsage: mapCodexCredits(src.raw.credits),
    planType: typeof src.raw.planType === 'string' ? src.raw.planType : undefined,
    reset: mapRpcRateLimitResetCredits(src.resetCredits),
    allowDecrease: false
  }
}

export function mergeCodexFields(
  base: ProviderRateLimits | null,
  baseObs: CodexFieldObservedAt | undefined,
  src: Src,
  obsAt: number,
  now: number
) {
  const inc = unpack(src)
  const inh = base ? withoutResetWindows(base, now) : null
  const fieldObservedAt: CodexFieldObservedAt = {}
  let anyAccepted = false
  let anyRejected = false
  let keptFromBase = false

  const keep = (
    f: keyof CodexFieldObservedAt,
    o: number | undefined,
    rej: boolean,
    has: boolean
  ) => {
    anyRejected ||= rej
    keptFromBase ||= has
    if (o !== undefined) {
      fieldObservedAt[f] = o
    }
  }

  const win = (
    f: 'session' | 'weekly' | 'monthly',
    next: LazyWin | null,
    prev?: RateLimitWindow | null
  ) => {
    const live = prev && (prev.resetsAt === null || prev.resetsAt > now) ? prev : null
    const liveObs = live ? fieldObs(base, baseObs, f) : undefined
    if (!next) {
      keep(f, liveObs, false, live !== null)
      return live
    }
    const stale =
      (next.resetsAt !== null && next.resetsAt <= now) ||
      (live !== null &&
        ((liveObs !== undefined && obsAt < liveObs) ||
          (!inc.allowDecrease && staleWin(live, next, now))))
    if (stale) {
      keep(f, liveObs, true, live !== null)
      return live
    }
    anyAccepted = true
    if (live && isSameWindow(live, next)) {
      fieldObservedAt[f] = Math.max(liveObs ?? 0, obsAt)
      return live
    }
    fieldObservedAt[f] = obsAt
    return next.build()
  }

  const scalar = <T>(
    f: 'extraUsage' | 'planType' | 'rateLimitResetCredits',
    has: boolean,
    next: T,
    prev: T
  ): T => {
    const pObs = fieldObs(base, baseObs, f)
    if (has && (pObs === undefined || obsAt >= pObs)) {
      anyAccepted = true
      fieldObservedAt[f] = obsAt
      return next
    }
    keep(f, pObs, has, prev !== null && prev !== undefined)
    return prev
  }

  const session = win('session', inc.session, inh?.session)
  const weekly = win('weekly', inc.weekly, inh?.weekly)
  const monthly = session || weekly ? null : win('monthly', inc.monthly, inh?.monthly)
  const extraUsage = scalar('extraUsage', inc.hasCredits, inc.extraUsage, inh?.extraUsage ?? null)
  const pNext = usablePlan(inc.planType)
  const planType = scalar('planType', pNext !== undefined, pNext, usablePlan(inh?.planType))
  const rc = scalar(
    'rateLimitResetCredits',
    inc.reset !== undefined,
    inc.reset,
    inh?.rateLimitResetCredits
  )
  return {
    session,
    weekly,
    monthly,
    extraUsage,
    planType,
    rateLimitResetCredits: rc,
    fieldObservedAt,
    anyAccepted,
    anyRejected,
    keptFromBase
  }
}

export function buildCodexLiveReading(
  m: ReturnType<typeof mergeCodexFields>,
  updatedAt: number,
  extra?: Partial<ProviderRateLimits>,
  meta?: ProviderRateLimits['usageMetadata'],
  forceLive = true
): ProviderRateLimits {
  const rc = m.rateLimitResetCredits
  const usageMetadata = forceLive
    ? { ...meta, source: 'live-session' as const, lastSuccessfulSource: 'live-session' as const }
    : meta
  return {
    ...extra,
    provider: 'codex',
    session: m.session,
    weekly: m.weekly,
    monthly: m.monthly,
    ...(rc !== undefined ? { rateLimitResetCredits: rc } : {}),
    extraUsage: m.extraUsage ?? null,
    ...(m.planType ? { planType: m.planType } : {}),
    updatedAt,
    error: null,
    status: 'ok',
    usageMetadata
  }
}
