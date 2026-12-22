import { useTranslate } from '@/i18n/use-translate'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { validResetAt } from '../../../../../shared/agent-usage/rate-limits/rate-limit-reset-format'
import {
  usageResetTimes,
  usageSummaryWithoutResetWindows
} from '../../../../../shared/agent-usage/rate-limits/without-reset-windows'
import { getLastResetSection, type UsageSection } from './usage-headline-sections'
import { useResetExpiryClock } from './useResetCountdownClock'

export type CurrentUsage = {
  /** The summary reading without the limits that have reset. */
  limits: ProviderRateLimits | null
  /** The limit to name on a surface that `limits` leaves with no number to show. */
  lastReset: UsageSection | null
  now: number
}

/** The reset, then the midnight after it, when "Reset at 3:40 PM" gains a date. */
function captionTimes(resetsAt: number | null | undefined): number[] {
  const at = validResetAt(resetsAt)
  return at === null ? [] : [at, new Date(at).setHours(24, 0, 0, 0)]
}

/** A provider's usage, updated as each limit resets while `enabled`. */
export function useCurrentUsage(
  reading: ProviderRateLimits | null | undefined,
  enabled = true
): CurrentUsage {
  const t = useTranslate()
  const now = useResetExpiryClock(
    enabled && reading ? usageResetTimes(reading).flatMap(captionTimes) : []
  )
  return {
    limits: reading ? usageSummaryWithoutResetWindows(reading, now) : null,
    // A balance never took a reset limit's place on these surfaces, so it must not hide it.
    lastReset: reading
      ? getLastResetSection({ ...reading, extraUsage: null, prepaidBalance: null }, now, t)
      : null,
    now
  }
}
