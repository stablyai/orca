import type {
  InactiveAccountUsage,
  ProviderRateLimits
} from '../../../shared/agent-usage/rate-limits/rate-limit-types'

/** Readings of saved accounts that are not selected, by account id. */
export function listInactiveUsage(
  cache: Map<string, ProviderRateLimits>,
  fetching: Set<string>
): InactiveAccountUsage[] {
  const result: InactiveAccountUsage[] = []
  for (const [accountId, limits] of cache) {
    result.push({
      accountId,
      rateLimits: limits,
      updatedAt: limits.updatedAt,
      isFetching: fetching.has(accountId)
    })
  }
  // New uncached accounts still need loading indicators.
  for (const accountId of fetching) {
    if (!cache.has(accountId)) {
      result.push({
        accountId,
        rateLimits: null,
        updatedAt: 0,
        isFetching: true
      })
    }
  }
  return result
}

export function pruneInactiveUsage(
  ids: readonly { id: string }[] | undefined,
  cache: Map<string, ProviderRateLimits>,
  fetching: Set<string>
): void {
  const currentIds = new Set((ids ?? []).map((account) => account.id))
  for (const accountId of cache.keys()) {
    if (!currentIds.has(accountId)) {
      cache.delete(accountId)
    }
  }
  for (const accountId of fetching) {
    if (!currentIds.has(accountId)) {
      fetching.delete(accountId)
    }
  }
}
