import type {
  ProviderRateLimits,
  RateLimitWindow
} from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import { isSameUsageSlot } from '../../../shared/agent-usage/rate-limits/account-usage-observations'
import { usageSignedOutAt } from '../../../shared/agent-usage/rate-limits/usage-sign-out'

export function retainSpentWindows(
  fresh: ProviderRateLimits,
  previous: ProviderRateLimits,
  now: number
): ProviderRateLimits {
  const account = previous.usageMetadata?.readingAccount
  if (
    !account ||
    !isSameUsageSlot(
      account,
      fresh.usageMetadata?.readingAccount ?? fresh.usageMetadata?.attemptedAccount
    ) ||
    usageSignedOutAt(fresh) !== undefined ||
    usageSignedOutAt(previous) !== undefined
  ) {
    return fresh
  }
  const spent = (window?: RateLimitWindow | null) =>
    window && window.usedPercent >= 100 && window.resetsAt != null && window.resetsAt > now
      ? window
      : null
  const fableWeekly = spent(previous.fableWeekly)
  if (fresh.status === 'ok') {
    return fableWeekly && !fresh.fableWeekly ? { ...fresh, fableWeekly } : fresh
  }
  const session = spent(previous.session)
  const weekly = spent(previous.weekly)
  const monthly = spent(previous.monthly)
  if (!session && !weekly && !monthly && !fableWeekly) {
    return fresh
  }
  return {
    ...fresh,
    session,
    weekly,
    monthly,
    fableWeekly,
    updatedAt: previous.updatedAt,
    extraUsage: previous.extraUsage,
    usageMetadata: { ...fresh.usageMetadata, readingAccount: account }
  }
}
