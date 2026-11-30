import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { InactiveQoderAccountInfo } from '../../qoder-accounts/service'
import { fetchQoderRateLimits } from '../providers/qoder/qoder-usage-fetcher'

export async function runInactiveQoderAccountFetch(params: {
  accounts: readonly InactiveQoderAccountInfo[]
  signal: AbortSignal
  isStillCurrent: (accountId: string) => boolean
  applyStalePolicy: (
    fresh: ProviderRateLimits,
    cached: ProviderRateLimits | null
  ) => ProviderRateLimits
  cache: Map<string, ProviderRateLimits>
  fetching: Set<string>
  pushToRenderer: () => void
}): Promise<void> {
  const { accounts, signal, isStillCurrent, applyStalePolicy, cache, fetching, pushToRenderer } =
    params
  for (const account of accounts) {
    if (signal.aborted || !isStillCurrent(account.id)) {
      fetching.delete(account.id)
      if (!isStillCurrent(account.id)) {
        cache.delete(account.id)
      }
      pushToRenderer()
      continue
    }
    fetching.add(account.id)
    pushToRenderer()
    try {
      const fresh = await fetchQoderRateLimits({
        configDir: account.configDir,
        provenance: account.provenance,
        isManagedAccount: account.isManagedAccount,
        signal
      })
      if (signal.aborted || !isStillCurrent(account.id)) {
        fetching.delete(account.id)
        if (!isStillCurrent(account.id)) {
          cache.delete(account.id)
        }
        pushToRenderer()
        continue
      }
      cache.set(account.id, applyStalePolicy(fresh, cache.get(account.id) ?? null))
    } catch {
      if (signal.aborted || !isStillCurrent(account.id)) {
        cache.delete(account.id)
      }
    }
    fetching.delete(account.id)
    pushToRenderer()
  }
}
