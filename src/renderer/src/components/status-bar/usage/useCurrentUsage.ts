import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import {
  usageResetTimes,
  usageSummaryWithoutResetWindows
} from '../../../../../shared/agent-usage/rate-limits/without-reset-windows'
import { useResetExpiryClock } from './useResetCountdownClock'

/** A provider's summary reading without the limits that have reset, updated as each one resets
 *  while `enabled`. */
export function useCurrentUsage(
  reading: ProviderRateLimits | null | undefined,
  enabled = true
): ProviderRateLimits | null {
  const now = useResetExpiryClock(enabled && reading ? usageResetTimes(reading) : [])
  return reading ? usageSummaryWithoutResetWindows(reading, now) : null
}
