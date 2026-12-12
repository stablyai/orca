import type { Translate } from '@/i18n/use-translate'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { UsageDetailsAccountRow } from './usage-details-model'
import { getUsageRosterRowState } from './usage-roster-row-state'

/** When history stands in for a finished failed read, keep the live reason (e.g. "Updates when Claude runs"). */
export function withFallbackReason(
  row: UsageDetailsAccountRow,
  liveLimits: ProviderRateLimits | null,
  limits: ProviderRateLimits | null,
  fetching: boolean,
  t: Translate
): UsageDetailsAccountRow {
  // Why: a refetch keeps the previous failed result, which no longer explains the row.
  if (fetching || !liveLimits || limits === liveLimits) {
    return row
  }
  if (liveLimits.status !== 'error' && liveLimits.status !== 'unavailable') {
    return row
  }
  const reason = getUsageRosterRowState(liveLimits, false, t).statusLabel
  return reason ? { ...row, staleReason: reason } : row
}

export function hasReadableWindows(limits: ProviderRateLimits | null): boolean {
  if (!limits) {
    return false
  }
  return Boolean(
    limits.session ||
    limits.weekly ||
    limits.fableWeekly ||
    limits.monthly ||
    (limits.buckets && limits.buckets.length > 0)
  )
}
