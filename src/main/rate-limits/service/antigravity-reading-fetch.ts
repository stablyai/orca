import type { LocalAccountRuntimeTarget } from '../../../shared/agent-accounts/local-account-runtime'
import type { NetworkProxySettings } from '../../../shared/network/network-proxy'
import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'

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
