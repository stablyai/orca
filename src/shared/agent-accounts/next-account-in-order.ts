import type { ProviderRateLimits } from '../agent-usage/rate-limits/rate-limit-types'
import { spentLimitWindowsUntil } from '../agent-usage/rate-limits/rate-limit-spent-windows'

/** Candidates from the top of saved order, excluding `currentId`. */
export function accountsFromTopInOrder<T extends { id: string }>(
  ordered: readonly T[],
  currentId: string | null | undefined
): T[] {
  return ordered.filter((account) => account.id !== currentId)
}

/** Undefined is unknown or room, null is known spent with no reset. Paid overage adds no room. */
export function subscriptionSpentUntil(
  reading: ProviderRateLimits | null,
  modelWindow: 'fableWeekly' | undefined,
  now: number
): number | null | undefined {
  if (reading?.status !== 'ok') {
    return undefined
  }
  return spentLimitWindowsUntil(
    [reading.session, reading.weekly, reading.monthly, modelWindow && reading[modelWindow]],
    Number.POSITIVE_INFINITY,
    now
  )
}
