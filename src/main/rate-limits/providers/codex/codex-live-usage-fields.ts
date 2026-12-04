import type {
  ProviderRateLimits,
  RateLimitWindow
} from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { withoutResetWindows } from '../../service/service-result-policy'

const SAME_WINDOW_TOLERANCE_MS = 60 * 1000

export type CodexFieldObservedAt = {
  session?: number
  weekly?: number
  monthly?: number
  extraUsage?: number
  planType?: number
  rateLimitResetCredits?: number
}

export const isSameReset = (a: number | null, b: number | null): boolean =>
  a === null || b === null ? a === b : Math.abs(a - b) <= SAME_WINDOW_TOLERANCE_MS

export const isSameWindow = (a: RateLimitWindow | null, b: RateLimitWindow | null): boolean =>
  a && b ? a.usedPercent === b.usedPercent && isSameReset(a.resetsAt, b.resetsAt) : a === b

export const usablePlan = (plan: string | null | undefined): string | undefined =>
  typeof plan === 'string' && plan.length > 0 && plan !== 'unknown' ? plan : undefined

function isStaleWindow(cur: RateLimitWindow, next: RateLimitWindow, now: number): boolean {
  if (cur.resetsAt !== null && cur.resetsAt <= now) {
    return false
  }
  if (cur.resetsAt !== null && next.resetsAt === null) {
    return true
  }
  if (
    cur.resetsAt !== null &&
    next.resetsAt !== null &&
    next.resetsAt < cur.resetsAt - SAME_WINDOW_TOLERANCE_MS
  ) {
    return true
  }
  return isSameReset(cur.resetsAt, next.resetsAt) && next.usedPercent < cur.usedPercent
}

function fieldObserved(
  reading: ProviderRateLimits | null,
  tracked: CodexFieldObservedAt | undefined,
  field: keyof CodexFieldObservedAt
): number | undefined {
  if (tracked?.[field] !== undefined) {
    return tracked[field]
  }
  if (!reading || reading.status !== 'ok') {
    return undefined
  }
  const present =
    field === 'planType'
      ? usablePlan(reading.planType) !== undefined
      : field === 'rateLimitResetCredits'
        ? reading.rateLimitResetCredits !== undefined
        : (reading[field] ?? null) !== null
  return present ? reading.updatedAt : undefined
}

export function stampReadingFields(reading: ProviderRateLimits, at: number): CodexFieldObservedAt {
  const out: CodexFieldObservedAt = {}
  if (reading.session) {
    out.session = at
  }
  if (reading.weekly) {
    out.weekly = at
  }
  if (reading.monthly) {
    out.monthly = at
  }
  if (reading.extraUsage) {
    out.extraUsage = at
  }
  if (usablePlan(reading.planType)) {
    out.planType = at
  }
  if (reading.rateLimitResetCredits !== undefined) {
    out.rateLimitResetCredits = at
  }
  return out
}

export function mergeCodexFields(
  base: ProviderRateLimits | null,
  baseObserved: CodexFieldObservedAt | undefined,
  incoming: ProviderRateLimits,
  observedAt: number,
  now: number,
  hasCredits: boolean,
  allowDecrease: boolean
) {
  const inherited = base ? withoutResetWindows(base, now) : null
  const fieldObservedAt: CodexFieldObservedAt = {}
  let anyAccepted = false
  let anyRejected = false

  const keep = (field: keyof CodexFieldObservedAt, obs: number | undefined, rejected: boolean) => {
    if (rejected) {
      anyRejected = true
    }
    if (obs !== undefined) {
      fieldObservedAt[field] = obs
    }
  }

  const windowField = (
    field: 'session' | 'weekly' | 'monthly',
    next: RateLimitWindow | null | undefined,
    prev: RateLimitWindow | null | undefined
  ): RateLimitWindow | null => {
    const live = prev && (prev.resetsAt === null || prev.resetsAt > now) ? prev : null
    const liveObs = live ? fieldObserved(base, baseObserved, field) : undefined
    if (!next) {
      keep(field, liveObs, false)
      return live
    }
    const expired = next.resetsAt !== null && next.resetsAt <= now
    const stale =
      live !== null &&
      ((liveObs !== undefined && observedAt < liveObs) ||
        (!allowDecrease && isStaleWindow(live, next, now)))
    if (expired || stale) {
      keep(field, liveObs, true)
      return live
    }
    anyAccepted = true
    if (live && isSameWindow(live, next)) {
      fieldObservedAt[field] = Math.max(liveObs ?? 0, observedAt)
      return live
    }
    fieldObservedAt[field] = observedAt
    return next
  }

  const scalar = <T>(
    field: 'extraUsage' | 'planType' | 'rateLimitResetCredits',
    hasNext: boolean,
    next: T,
    prev: T
  ): T => {
    const prevObs = fieldObserved(base, baseObserved, field)
    if (hasNext && (prevObs === undefined || observedAt >= prevObs)) {
      anyAccepted = true
      fieldObservedAt[field] = observedAt
      return next
    }
    keep(field, prevObs, hasNext)
    return prev
  }

  const session = windowField('session', incoming.session, inherited?.session)
  const weekly = windowField('weekly', incoming.weekly, inherited?.weekly)
  const monthly =
    session || weekly ? null : windowField('monthly', incoming.monthly, inherited?.monthly)
  const incomingPlan = usablePlan(incoming.planType)
  const extraUsage = scalar(
    'extraUsage',
    hasCredits,
    incoming.extraUsage ?? null,
    inherited?.extraUsage ?? null
  )
  const planType = scalar(
    'planType',
    incomingPlan !== undefined,
    incomingPlan,
    usablePlan(inherited?.planType)
  )
  const rateLimitResetCredits = scalar(
    'rateLimitResetCredits',
    incoming.rateLimitResetCredits !== undefined,
    incoming.rateLimitResetCredits,
    inherited?.rateLimitResetCredits
  )
  return {
    session,
    weekly,
    monthly,
    extraUsage,
    planType,
    rateLimitResetCredits,
    fieldObservedAt,
    anyAccepted,
    anyRejected
  }
}

export function buildCodexLiveReading(
  merged: ReturnType<typeof mergeCodexFields>,
  updatedAt: number,
  extra?: Partial<ProviderRateLimits>,
  usageMetadata?: ProviderRateLimits['usageMetadata']
): ProviderRateLimits {
  return {
    ...extra,
    provider: 'codex',
    session: merged.session,
    weekly: merged.weekly,
    monthly: merged.monthly,
    ...(merged.rateLimitResetCredits !== undefined
      ? { rateLimitResetCredits: merged.rateLimitResetCredits }
      : {}),
    ...(merged.extraUsage ? { extraUsage: merged.extraUsage } : { extraUsage: null }),
    ...(merged.planType ? { planType: merged.planType } : {}),
    updatedAt,
    error: null,
    status: 'ok',
    usageMetadata: {
      ...usageMetadata,
      source: 'live-session',
      lastSuccessfulSource: 'live-session'
    }
  }
}
