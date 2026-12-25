import type { RateLimitWindow } from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import {
  parseGrokResetDescription as parseResetDescription,
  type GrokBillingConfig,
  type GrokMoneyVal
} from './grok-usage-result'

const WEEKLY_WINDOW_MINUTES = 10_080
const MONTHLY_WINDOW_MINUTES = 43_200

function timestampsMatch(left: string | undefined, right: string | undefined): boolean {
  const leftTimestamp = left ? Date.parse(left) : Number.NaN
  const rightTimestamp = right ? Date.parse(right) : Number.NaN
  return Number.isFinite(leftTimestamp) && leftTimestamp === rightTimestamp
}

function hasConfirmedWeeklyPeriod(config: GrokBillingConfig): boolean {
  const period = config.currentPeriod
  // Matching weekly bounds prove the period, not consumption; resolveWeeklyPercent checks other evidence first (#15740).
  return (
    period?.type === 'USAGE_PERIOD_TYPE_WEEKLY' &&
    timestampsMatch(period.start, config.billingPeriodStart) &&
    timestampsMatch(period.end, config.billingPeriodEnd)
  )
}

function usageScalars(config: GrokBillingConfig): (GrokMoneyVal | undefined)[] {
  return [
    config.onDemandCap,
    config.onDemandUsed,
    config.prepaidBalance,
    config.monthlyLimit,
    config.used
  ]
}

export function reportsPositiveSpend(config: GrokBillingConfig): boolean {
  return [config.onDemandUsed, config.used].some((value) => (parseMoneyVal(value) ?? 0) > 0)
}

function hasZeroOnDemandCap(config: GrokBillingConfig): boolean {
  // Number() rejects numeric prefixes like "0invalid" accepted by parseMoneyVal.
  return parseMoneyVal(config.onDemandCap) === 0 && Number(config.onDemandCap?.val) === 0
}

// Monthly `used` survives a weekly reset, so it cannot disprove a zero week that began later (#79194).
export function defaultUsedPredatesWeek(
  weeklyConfig: GrokBillingConfig,
  defaultConfig: GrokBillingConfig
): boolean {
  return (
    weeklyConfig.used === undefined &&
    hasZeroOnDemandCap(weeklyConfig) &&
    Date.parse(defaultConfig.billingPeriodStart ?? '') <
      Date.parse(weeklyConfig.currentPeriod?.start ?? '')
  )
}

function omittedPercentIsUnreported(config: GrokBillingConfig): boolean {
  if (hasZeroOnDemandCap(config)) {
    return reportsPositiveSpend(config)
  }
  return usageScalars(config).some((value) => parseMoneyVal(value) === 0)
}

export function reportsAnyUsageScalar(config: GrokBillingConfig): boolean {
  return usageScalars(config).some((value) => parseMoneyVal(value) !== null)
}

function isFreeSubscriptionTier(tier: string | undefined): boolean {
  return /^(?:subscription_tier_)?free$/i.test(tier?.trim() ?? '')
}

function resolveWeeklyPercent(config: GrokBillingConfig): number | null {
  const reported = config.creditUsagePercent
  if (typeof reported === 'number' && Number.isFinite(reported)) {
    return reported
  }
  if (reported !== undefined) {
    return null
  }
  // Free accounts omit creditUsagePercent while metering a separate token cap; never synthesize 0% (#42145).
  if (
    isFreeSubscriptionTier(config.subscriptionTier) ||
    omittedPercentIsUnreported(config) ||
    mapMonthlyUsage(config) !== null
  ) {
    return null
  }
  return hasConfirmedWeeklyPeriod(config) ? 0 : null
}

export function mapWeeklyCredits(config: GrokBillingConfig): RateLimitWindow | null {
  const usedPercent = resolveWeeklyPercent(config)
  if (usedPercent === null) {
    return null
  }
  const periodEnd = config.currentPeriod?.end ?? config.billingPeriodEnd
  const resetsAt = periodEnd ? Date.parse(periodEnd) : null
  return {
    usedPercent: Math.min(100, Math.max(0, usedPercent)),
    windowMinutes: WEEKLY_WINDOW_MINUTES,
    resetsAt: resetsAt !== null && Number.isFinite(resetsAt) ? resetsAt : null,
    resetDescription: parseResetDescription(periodEnd)
  }
}

function parseMoneyVal(value: GrokMoneyVal | undefined): number | null {
  const raw = value?.val
  const num = typeof raw === 'string' ? Number.parseFloat(raw) : raw
  return typeof num === 'number' && Number.isFinite(num) ? num : null
}

export function mapMonthlyUsage(config: GrokBillingConfig): RateLimitWindow | null {
  const limit = parseMoneyVal(config.monthlyLimit)
  const used = parseMoneyVal(config.used)
  // Invalid or zero denominators cannot establish quota percentages.
  if (limit === null || used === null || limit <= 0) {
    return null
  }
  const usedPercent = Math.min(100, Math.max(0, (used / limit) * 100))
  const periodEnd = config.currentPeriod?.end ?? config.billingPeriodEnd
  const resetsAt = periodEnd ? Date.parse(periodEnd) : null
  return {
    usedPercent,
    windowMinutes: MONTHLY_WINDOW_MINUTES,
    resetsAt: resetsAt !== null && Number.isFinite(resetsAt) ? resetsAt : null,
    resetDescription: parseResetDescription(periodEnd)
  }
}
