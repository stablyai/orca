import type { ProviderRateLimits } from '../agent-usage/rate-limits/rate-limit-types'
import { spentLimitWindowsUntil } from '../agent-usage/rate-limits/rate-limit-spent-windows'

/** Candidates after `currentId` in saved order, wrapping around to earlier accounts. */
export function accountsAfterInOrder<T extends { id: string }>(
  ordered: readonly T[],
  currentId: string | null | undefined
): T[] {
  const index = currentId ? ordered.findIndex((account) => account.id === currentId) : -1
  if (index < 0) {
    return ordered.filter((account) => account.id !== currentId)
  }
  return [...ordered.slice(index + 1), ...ordered.slice(0, index)]
}

/** `accountsAfterInOrder(...).length > 0` without building the list. */
export function hasAccountAfter(
  ordered: readonly { id: string }[],
  currentId: string | null | undefined
): boolean {
  const index = currentId ? ordered.findIndex((account) => account.id === currentId) : -1
  return index >= 0 ? ordered.length > 1 : ordered.some((account) => account.id !== currentId)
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
