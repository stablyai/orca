import type {
  ExtraUsageBalance,
  ProviderRateLimits,
  RateLimitBucket,
  RateLimitWindow,
  UsageRateLimitMetadata
} from '../../../../shared/agent-usage/rate-limits/rate-limit-types'

const MONTHLY_WINDOW_MINUTES = 30 * 24 * 60
const MAX_PLAN_LABEL_LENGTH = 64
// Plausible Unix seconds for a billing reset (2001 through 2100); anything else is a unit mismatch.
const MIN_RESET_SECONDS = 1_000_000_000
const MAX_RESET_SECONDS = 4_102_444_800
const MIN_RESET_MS = MIN_RESET_SECONDS * 1000
const MAX_RESET_MS = MAX_RESET_SECONDS * 1000

type KiroCreditBreakdown = {
  resourceType?: unknown
  currentUsageWithPrecision?: unknown
  currentUsage?: unknown
  usageLimitWithPrecision?: unknown
  usageLimit?: unknown
  currentOveragesWithPrecision?: unknown
  currentOverages?: unknown
  overageCapWithPrecision?: unknown
  overageCap?: unknown
  nextDateReset?: unknown
  freeTrialInfo?: unknown
  bonuses?: unknown
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function asNonNegativeNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null
}

function clampPercent(used: number, limit: number): number {
  return Math.min(100, Math.max(0, (used / limit) * 100))
}

export function parseKiroResetTimestampMs(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) {
    if (value >= MIN_RESET_SECONDS && value <= MAX_RESET_SECONDS) {
      return Math.round(value * 1000)
    }
    if (value >= MIN_RESET_MS && value <= MAX_RESET_MS) {
      return Math.round(value)
    }
    return null
  }
  if (typeof value === 'string' && value.trim().length > 0) {
    const parsed = Date.parse(value)
    if (Number.isFinite(parsed) && parsed >= MIN_RESET_MS && parsed <= MAX_RESET_MS) {
      return Math.round(parsed)
    }
  }
  return null
}

function mapOverage(
  credit: KiroCreditBreakdown,
  overageStatus: unknown,
  overageUsed: number,
  resetsAt: number | null
): ExtraUsageBalance | null {
  const cap = asNonNegativeNumber(credit.overageCapWithPrecision ?? credit.overageCap)
  if (overageStatus !== 'ENABLED' || cap === null || cap === 0) {
    return null
  }
  return {
    unit: 'credits',
    enabled: true,
    disabledReason: null,
    resetsAt,
    balance: Math.max(0, cap - overageUsed),
    unlimited: false
  }
}

function mapFreeTrialBucket(raw: unknown): RateLimitBucket | null {
  if (!isRecord(raw) || raw.freeTrialStatus !== 'ACTIVE') {
    return null
  }
  const limit = asNonNegativeNumber(raw.usageLimitWithPrecision ?? raw.usageLimit)
  const used = asNonNegativeNumber(raw.currentUsageWithPrecision ?? raw.currentUsage)
  if (limit === null || limit === 0 || used === null) {
    return null
  }
  return {
    id: 'free-trial',
    name: 'Free trial',
    usedPercent: clampPercent(used, limit),
    windowMinutes: MONTHLY_WINDOW_MINUTES,
    resetsAt: parseKiroResetTimestampMs(raw.freeTrialExpiry),
    resetDescription: null,
    usedAmount: used,
    limitAmount: limit,
    unit: 'credits'
  }
}

function mapBonusBucket(rawBonuses: unknown): {
  bucket: RateLimitBucket | null
  hasOpaqueBonus: boolean
} {
  if (!Array.isArray(rawBonuses) || rawBonuses.length === 0) {
    return { bucket: null, hasOpaqueBonus: false }
  }
  let totalUsed = 0
  let totalLimit = 0
  let earliestReset: number | null = null
  let hasOpaqueBonus = false

  for (const item of rawBonuses) {
    if (!isRecord(item)) {
      hasOpaqueBonus = true
      continue
    }
    if (typeof item.status === 'string' && item.status !== 'ACTIVE') {
      continue
    }
    const limit = asNonNegativeNumber(item.usageLimitWithPrecision ?? item.usageLimit)
    const used = asNonNegativeNumber(item.currentUsageWithPrecision ?? item.currentUsage)
    if (limit === null || limit === 0 || used === null) {
      hasOpaqueBonus = true
      continue
    }
    totalUsed += used
    totalLimit += limit
    const expiry = parseKiroResetTimestampMs(item.expiresAt)
    if (expiry !== null && (earliestReset === null || expiry < earliestReset)) {
      earliestReset = expiry
    }
  }

  if (totalLimit === 0) {
    return { bucket: null, hasOpaqueBonus }
  }
  return {
    bucket: {
      id: 'bonus-credits',
      name: 'Bonus credits',
      usedPercent: clampPercent(totalUsed, totalLimit),
      windowMinutes: MONTHLY_WINDOW_MINUTES,
      resetsAt: earliestReset,
      resetDescription: null,
      usedAmount: totalUsed,
      limitAmount: totalLimit,
      unit: 'credits'
    },
    hasOpaqueBonus
  }
}

function parsePlanTitle(payload: Record<string, unknown>): string | null {
  const info = isRecord(payload.subscriptionInfo) ? payload.subscriptionInfo : null
  const title = info?.subscriptionTitle
  if (typeof title !== 'string') {
    return null
  }
  const trimmed = title.trim().slice(0, MAX_PLAN_LABEL_LENGTH).trim()
  return trimmed.length > 0 ? trimmed : null
}

function parseError(message: string, usageMetadata: UsageRateLimitMetadata): ProviderRateLimits {
  return {
    provider: 'kiro',
    session: null,
    weekly: null,
    monthly: null,
    updatedAt: Date.now(),
    error: message,
    status: 'error',
    usageMetadata: { ...usageMetadata, failureKind: 'parse' }
  }
}

export function mapKiroUsageLimits(
  payload: unknown,
  usageMetadata: UsageRateLimitMetadata
): ProviderRateLimits {
  if (!isRecord(payload) || !Array.isArray(payload.usageBreakdownList)) {
    return parseError('Invalid Kiro usage response', usageMetadata)
  }
  const credits = payload.usageBreakdownList.filter(
    (item): item is KiroCreditBreakdown => isRecord(item) && item.resourceType === 'CREDIT'
  )
  if (credits.length !== 1) {
    return parseError('Kiro usage response did not report one credit balance', usageMetadata)
  }
  const credit = credits[0]
  const limit = asNonNegativeNumber(credit.usageLimitWithPrecision ?? credit.usageLimit)
  const totalUsed = asNonNegativeNumber(credit.currentUsageWithPrecision ?? credit.currentUsage)
  const overageUsed = asNonNegativeNumber(
    credit.currentOveragesWithPrecision ?? credit.currentOverages ?? 0
  )
  const freeTrialBucket = mapFreeTrialBucket(credit.freeTrialInfo)
  const { bucket: bonusBucket, hasOpaqueBonus } = mapBonusBucket(credit.bonuses)

  if (totalUsed === null || overageUsed === null || overageUsed > totalUsed) {
    return parseError('Kiro usage response contained no usable credit limit', usageMetadata)
  }
  const hasPlanLimit = limit !== null && limit > 0
  if (!hasPlanLimit && !freeTrialBucket && !bonusBucket) {
    return parseError('Kiro usage response contained no usable credit limit', usageMetadata)
  }

  const resetsAt = parseKiroResetTimestampMs(credit.nextDateReset ?? payload.nextDateReset)
  const planUsed = totalUsed - overageUsed
  // When bonuses lack separate numbers, currentUsage can mix bonus and plan spend; suppress only the plan bar.
  const monthly: RateLimitWindow | null =
    hasPlanLimit && !hasOpaqueBonus
      ? {
          usedPercent: clampPercent(planUsed, limit),
          windowMinutes: MONTHLY_WINDOW_MINUTES,
          resetsAt,
          resetDescription: null,
          usedAmount: planUsed,
          limitAmount: limit,
          unit: 'credits'
        }
      : !hasPlanLimit && freeTrialBucket
        ? {
            usedPercent: freeTrialBucket.usedPercent,
            windowMinutes: MONTHLY_WINDOW_MINUTES,
            resetsAt: freeTrialBucket.resetsAt ?? resetsAt,
            resetDescription: null,
            usedAmount: freeTrialBucket.usedAmount,
            limitAmount: freeTrialBucket.limitAmount,
            unit: 'credits'
          }
        : null

  const buckets: RateLimitBucket[] = []
  if (hasPlanLimit && freeTrialBucket) {
    buckets.push(freeTrialBucket)
  }
  if (bonusBucket) {
    buckets.push(bonusBucket)
  }

  const overageConfiguration = isRecord(payload.overageConfiguration)
    ? payload.overageConfiguration
    : null
  return {
    provider: 'kiro',
    session: null,
    weekly: null,
    monthly,
    ...(buckets.length > 0 ? { buckets } : {}),
    extraUsage: mapOverage(credit, overageConfiguration?.overageStatus, overageUsed, resetsAt),
    planType: parsePlanTitle(payload),
    updatedAt: Date.now(),
    error: null,
    status: 'ok',
    usageMetadata
  }
}
