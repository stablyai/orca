import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
// A null slot means loading to readers; a disabled meter must settle instead.
export function disabledUsageSnapshot(
  provider: ProviderRateLimits['provider'],
  now: number = Date.now()
): ProviderRateLimits {
  return {
    provider,
    session: null,
    weekly: null,
    updatedAt: now,
    error: null,
    status: 'idle'
  }
}

export const KIMI_USAGE_DISABLED: ProviderRateLimits = {
  ...disabledUsageSnapshot('kimi', 0),
  status: 'unavailable'
}
