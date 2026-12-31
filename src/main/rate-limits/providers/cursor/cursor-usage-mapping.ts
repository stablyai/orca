import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import {
  CURSOR_MODELS_BUCKET_NAME,
  CURSOR_ON_DEMAND_BUCKET_NAME,
  CURSOR_OTHER_MODELS_BUCKET_NAME
} from '#shared/agent-usage/rate-limits/cursor-usage-buckets'
import type {
  RateLimitBucket,
  RateLimitWindow
} from '#shared/agent-usage/rate-limits/rate-limit-types'
import { parseUsageNumber } from '../usage-number'

const MONTHLY_WINDOW_MINUTES = 43_200

const cursorPoolSchema = lazyZodSchema(() =>
  z
    .object({
      enabled: z.unknown(),
      used: z.unknown(),
      limit: z.unknown(),
      totalPercentUsed: z.unknown(),
      autoPercentUsed: z.unknown(),
      apiPercentUsed: z.unknown()
    })
    .partial()
)

const cursorUsageSummarySchema = lazyZodSchema(() =>
  z
    .object({
      billingCycleStart: z.unknown(),
      billingCycleEnd: z.unknown(),
      membershipType: z.unknown(),
      limitType: z.unknown(),
      isUnlimited: z.unknown(),
      // The dashboard sends null for absent pools; optional-only schemas would reject the entire valid response.
      individualUsage: z
        .object({
          plan: cursorPoolSchema.nullish(),
          // Team-limited accounts report the member's included allowance as `overall`.
          overall: cursorPoolSchema.nullish(),
          onDemand: cursorPoolSchema.nullish()
        })
        .partial()
        .nullish()
    })
    .partial()
)

const cursorUsageStatusSchema = lazyZodSchema(() =>
  z.object({
    availability: z.literal('available'),
    monthlyUsage: z
      .object({
        usedCents: z.unknown(),
        limitCents: z.unknown(),
        periodStart: z.unknown(),
        resetsAt: z.unknown()
      })
      .partial()
  })
)

type CursorPool = z.infer<typeof cursorPoolSchema>
export type CursorUsageSummary = z.infer<typeof cursorUsageSummarySchema>

const cursorCurrentPeriodSchema = lazyZodSchema(() =>
  z.object({
    billingCycleStart: z.unknown(),
    billingCycleEnd: z.unknown(),
    planUsage: cursorPoolSchema
  })
)

/** Accepts the raw dashboard body; an unrecognised shape maps to "nothing reported". */
export function parseCursorUsageSummary(data: unknown): CursorUsageSummary {
  const parsed = cursorUsageSummarySchema.safeParse(data)
  return parsed.success ? parsed.data : {}
}

export type CursorUsageMapping = {
  monthly: RateLimitWindow | null
  buckets: RateLimitBucket[]
  planType: string | null
  isUnlimited: boolean
  /** `monthly` is a team-limited member's `overall` pool, with no enabled plan pool beside it. */
  isTeamOverall: boolean
}

export function parseCursorTimestampMs(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) {
    // Dashboard billing fields mix epoch seconds and milliseconds.
    return value > 1e12 ? value : value * 1000
  }
  if (typeof value !== 'string' || !value.trim()) {
    return null
  }
  const trimmed = value.trim()
  if (/^\d+$/.test(trimmed)) {
    return parseCursorTimestampMs(Number(trimmed))
  }
  const parsed = Date.parse(trimmed)
  return Number.isFinite(parsed) ? parsed : null
}

function clampPercent(value: number): number {
  return Math.min(100, Math.max(0, value))
}

function resetDescription(resetsAtMs: number | null): string | null {
  if (resetsAtMs === null) {
    return null
  }
  const date = new Date(resetsAtMs)
  if (Number.isNaN(date.getTime())) {
    return null
  }
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}

function windowMinutesFor(startMs: number | null, endMs: number | null): number {
  if (startMs === null || endMs === null || endMs <= startMs) {
    return MONTHLY_WINDOW_MINUTES
  }
  return Math.max(1, Math.round((endMs - startMs) / 60_000))
}

// A disabled primary pool must not hide the fallback pool Cursor actually meters.
function preferEnabledPool(
  primary: CursorPool | null | undefined,
  fallback: CursorPool | null | undefined
): CursorPool | null | undefined {
  return primary?.enabled === false && fallback?.enabled === true ? fallback : (primary ?? fallback)
}

// On-demand's raw allowance avoids rounding in its reported percentage.
function poolPercent(
  pool: CursorPool | null | undefined,
  percentField: keyof CursorPool
): number | null {
  if (!pool) {
    return null
  }
  const used = parseUsageNumber(pool.used)
  const limit = parseUsageNumber(pool.limit)
  if (used !== null && limit !== null && limit > 0) {
    return (used / limit) * 100
  }
  return parseUsageNumber(pool[percentField])
}

export function mapCursorUsageSummary(summary: CursorUsageSummary): CursorUsageMapping {
  const startMs = parseCursorTimestampMs(summary.billingCycleStart)
  const endMs = parseCursorTimestampMs(summary.billingCycleEnd)
  const windowMinutes = windowMinutesFor(startMs, endMs)
  const description = resetDescription(endMs)
  const toWindow = (percent: number): RateLimitWindow => ({
    usedPercent: clampPercent(percent),
    windowMinutes,
    resetsAt: endMs,
    resetDescription: description
  })

  const individualPlan = summary.individualUsage?.plan
  const plan = preferEnabledPool(individualPlan, summary.individualUsage?.overall)
  // Team-owned zero pools must not imply healthy quota or suppress legacy fallback.
  const planEnabled = plan?.enabled !== false
  const buckets: RateLimitBucket[] = []
  const cursorModels = planEnabled ? parseUsageNumber(plan?.autoPercentUsed) : null
  if (cursorModels !== null) {
    buckets.push({ name: CURSOR_MODELS_BUCKET_NAME, ...toWindow(cursorModels) })
  }
  const otherModels = planEnabled ? parseUsageNumber(plan?.apiPercentUsed) : null
  if (otherModels !== null) {
    buckets.push({ name: CURSOR_OTHER_MODELS_BUCKET_NAME, ...toWindow(otherModels) })
  }

  // teamUsage.onDemand is team-wide spend, not this member's allowance, so it stays unmapped.
  const onDemand = summary.individualUsage?.onDemand
  const onDemandPercent =
    onDemand?.enabled === true ? poolPercent(onDemand, 'totalPercentUsed') : null
  if (onDemandPercent !== null) {
    buckets.push({ name: CURSOR_ON_DEMAND_BUCKET_NAME, ...toWindow(onDemandPercent) })
  }

  // The raw base allowance can report 100% while the actual plan still has capacity.
  const planPercent = planEnabled
    ? (parseUsageNumber(plan?.totalPercentUsed) ?? poolPercent(plan, 'totalPercentUsed'))
    : null
  const membership = summary.membershipType
  return {
    monthly: planPercent === null ? null : toWindow(planPercent),
    buckets,
    planType: typeof membership === 'string' && membership.trim() ? membership.trim() : null,
    isUnlimited: summary.isUnlimited === true,
    isTeamOverall:
      planPercent !== null &&
      summary.limitType === 'team' &&
      (!individualPlan || individualPlan.enabled === false)
  }
}

/** A missing bound stays usable; a supplied one must already have started or not yet ended. */
function partialPeriodBoundUsable(value: unknown, nowMs: number, bound: 'start' | 'end'): boolean {
  if (value == null) {
    return true
  }
  const ms = parseCursorTimestampMs(value)
  if (ms === null || !Number.isFinite(new Date(ms).getTime())) {
    return false
  }
  return bound === 'start' ? nowMs >= ms : nowMs < ms
}

function cursorPeriod(start: unknown, end: unknown): { startMs: number; endMs: number } | null {
  const startMs = parseCursorTimestampMs(start)
  const endMs = parseCursorTimestampMs(end)
  return startMs !== null &&
    endMs !== null &&
    endMs > startMs &&
    Number.isFinite(new Date(startMs).getTime()) &&
    Number.isFinite(new Date(endMs).getTime())
    ? { startMs, endMs }
    : null
}

export type CursorCurrentPeriodUsage = CursorUsageMapping & { periodMinutes: number }

export function mapCursorCurrentPeriodUsage(payload: unknown): CursorCurrentPeriodUsage | null {
  const parsed = cursorCurrentPeriodSchema.safeParse(payload)
  if (!parsed.success) {
    return null
  }
  const period = cursorPeriod(parsed.data.billingCycleStart, parsed.data.billingCycleEnd)
  if (!period) {
    return null
  }
  const { startMs, endMs } = period
  const mapped = mapCursorUsageSummary({
    billingCycleStart: startMs,
    billingCycleEnd: endMs,
    individualUsage: { plan: parsed.data.planUsage }
  })
  return mapped.monthly || mapped.buckets.length > 0
    ? { ...mapped, periodMinutes: windowMinutesFor(startMs, endMs) }
    : null
}

/** usage-summary lags for a team limit or an overall-only pool, not a normal enabled plan. */
export function isCursorTeamLimitedSummary(summary: CursorUsageSummary): boolean {
  const usage = summary.individualUsage
  if (usage?.plan?.enabled === true) {
    return false
  }
  const limitType = summary.limitType
  if (typeof limitType === 'string' && limitType.trim() === 'team') {
    return true
  }
  return usage?.overall?.enabled === true
}

/** The dashboard's current monthly meter, or null unless it is usable at `nowMs`. */
export function mapCursorUsageStatus(
  payload: unknown,
  summaryMonthly: RateLimitWindow | null,
  nowMs: number
): RateLimitWindow | null {
  const parsed = cursorUsageStatusSchema.safeParse(payload)
  if (!parsed.success) {
    return null
  }
  const monthly = parsed.data.monthlyUsage
  const usedCents = parseUsageNumber(monthly.usedCents)
  const limitCents = parseUsageNumber(monthly.limitCents)
  if (usedCents === null || usedCents < 0 || limitCents === null || limitCents <= 0) {
    return null
  }
  const usedPercent = clampPercent((usedCents / limitCents) * 100)
  if (monthly.periodStart == null || monthly.resetsAt == null) {
    if (
      !partialPeriodBoundUsable(monthly.periodStart, nowMs, 'start') ||
      !partialPeriodBoundUsable(monthly.resetsAt, nowMs, 'end')
    ) {
      return null
    }
    return summaryMonthly
      ? { ...summaryMonthly, usedPercent }
      : {
          usedPercent,
          windowMinutes: MONTHLY_WINDOW_MINUTES,
          resetsAt: null,
          resetDescription: null
        }
  }
  const period = cursorPeriod(monthly.periodStart, monthly.resetsAt)
  if (!period || nowMs < period.startMs || nowMs >= period.endMs) {
    return null
  }
  return {
    usedPercent,
    windowMinutes: windowMinutesFor(period.startMs, period.endMs),
    resetsAt: period.endMs,
    resetDescription: resetDescription(period.endMs)
  }
}

/** Clamp month-end in UTC so January 31 advances into February, not March. */
function addOneMonthUtc(startMs: number): number {
  const start = new Date(startMs)
  const year = start.getUTCFullYear()
  const month = start.getUTCMonth()
  const lastDayOfNextMonth = new Date(Date.UTC(year, month + 2, 0)).getUTCDate()
  return Date.UTC(
    year,
    month + 1,
    Math.min(start.getUTCDate(), lastDayOfNextMonth),
    start.getUTCHours(),
    start.getUTCMinutes(),
    start.getUTCSeconds(),
    start.getUTCMilliseconds()
  )
}

const legacyBucketSchema = lazyZodSchema(() =>
  z.object({ numRequests: z.unknown(), maxRequestUsage: z.unknown() }).partial()
)

const legacyQuotaSchema = lazyZodSchema(() =>
  z.record(z.string(), z.union([legacyBucketSchema, z.unknown()]))
)

/** Older plans meter per-model requests instead of currency allowance. */
export function mapCursorLegacyRequestQuota(payload: unknown): RateLimitWindow | null {
  const parsed = legacyQuotaSchema.safeParse(payload)
  if (!parsed.success) {
    return null
  }
  const quotas: { name: string; used: number; limit: number }[] = []
  for (const [name, value] of Object.entries(parsed.data)) {
    const entry = legacyBucketSchema.safeParse(value)
    if (!entry.success) {
      continue
    }
    const limit = parseUsageNumber(entry.data.maxRequestUsage)
    const used = parseUsageNumber(entry.data.numRequests)
    if (limit === null || limit <= 0 || used === null) {
      continue
    }
    quotas.push({ name, used, limit })
  }
  if (quotas.length === 0) {
    return null
  }
  // Legacy premium quota is gpt-4; otherwise use the largest reported ceiling.
  const quota =
    quotas.find((entry) => entry.name === 'gpt-4') ??
    quotas.sort((left, right) => right.limit - left.limit)[0]
  if (!quota) {
    return null
  }

  const startOfMonth = parseCursorTimestampMs(parsed.data.startOfMonth)
  const resetsAt = startOfMonth === null ? null : addOneMonthUtc(startOfMonth)
  return {
    usedPercent: clampPercent((quota.used / quota.limit) * 100),
    windowMinutes: MONTHLY_WINDOW_MINUTES,
    resetsAt,
    resetDescription: resetDescription(resetsAt)
  }
}
