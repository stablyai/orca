import type { LocalAccountRuntimeTarget } from '../../../shared/agent-accounts/local-account-runtime'
import type { NetworkProxySettings } from '../../../shared/network/network-proxy'
import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import { MIN_REFETCH_MS } from './service-types'

export function staleAntigravityRefreshAction(
  limits: ProviderRateLimits | null,
  now: number,
  options: {
    skipAutomated: boolean
    retryAfterActive: boolean
    failureRetryDue: boolean
  }
): 'none' | 'fetch' | 'retry-error' {
  if (!limits || limits.status === 'idle' || limits.status === 'fetching') {
    return 'fetch'
  }
  if (limits.status === 'ok' || limits.status === 'unavailable') {
    if (options.skipAutomated) {
      return 'none'
    }
    return limits.updatedAt <= 0 || now < limits.updatedAt || now - limits.updatedAt >= MIN_REFETCH_MS
      ? 'fetch'
      : 'none'
  }
  if (limits.status === 'error' && !options.retryAfterActive && options.failureRetryDue) {
    return 'retry-error'
  }
  return 'none'
}

export function fetchAntigravityReadingForTarget(options: {
  signal: AbortSignal
  target: LocalAccountRuntimeTarget
  targetKey: string
  networkProxySettings?: NetworkProxySettings
  isStillValid: () => boolean
}): Promise<ProviderRateLimits | null> {
  return import('../providers/antigravity/antigravity-usage-fetcher')
    .then(({ fetchAntigravityRateLimits }) =>
      options.isStillValid()
        ? fetchAntigravityRateLimits({
            signal: options.signal,
            target: options.target,
            networkProxySettings: options.networkProxySettings
          })
        : null
    )
    .catch((err): ProviderRateLimits => ({
      provider: 'antigravity',
      session: null,
      weekly: null,
      updatedAt: Date.now(),
      error: err instanceof Error ? err.message : 'Unknown error',
      status: 'error',
      usageMetadata: { authProvenance: options.targetKey }
    }))
}
