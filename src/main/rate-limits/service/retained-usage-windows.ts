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
    !isSameUsageSlot(account, fresh.usageMetadata?.attemptedAccount) ||
    usageSignedOutAt(fresh) !== undefined ||
    usageSignedOutAt(previous) !== undefined
  ) {
    return fresh
  }
  const spent = (window?: RateLimitWindow | null) =>
    window && window.usedPercent >= 100 && window.resetsAt != null && window.resetsAt > now
      ? window
      : null
  const windows = {
    session: spent(previous.session),
    weekly: spent(previous.weekly),
    monthly: spent(previous.monthly),
    fableWeekly: spent(previous.fableWeekly)
  }
  if (!Object.values(windows).some(Boolean)) {
    return fresh
  }
  return {
    ...fresh,
    ...windows,
    updatedAt: previous.updatedAt,
    extraUsage: previous.extraUsage,
    usageMetadata: { ...fresh.usageMetadata, readingAccount: account }
  }
}
