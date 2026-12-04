export function pruneInactiveAccountCache<T>(
  accounts: readonly { id: string }[],
  cache: Map<string, T>,
  fetching: Set<string>
): void {
  const currentIds = new Set(accounts.map((account) => account.id))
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
