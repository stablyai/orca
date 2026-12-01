import type { LocalAccountRuntimeTarget } from '../../../shared/agent-accounts/local-account-runtime'
import type { NetworkProxySettings } from '../../../shared/network/network-proxy'
import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import {
  settleSiblingProviderFetch,
  type SettledProviderResult
} from './service-sibling-provider-result'

export function prepareAntigravityUsageFetch(options: {
  signal: AbortSignal
  enabled: boolean
  gated: boolean
  previous: ProviderRateLimits | null
  target: LocalAccountRuntimeTarget
  networkProxySettings?: NetworkProxySettings
}): Promise<SettledProviderResult> | null {
  if (!options.enabled || options.gated) {
    return null
  }
  return settleSiblingProviderFetch(
    import('../providers/antigravity/antigravity-usage-fetcher').then(
      ({ fetchAntigravityRateLimits }) =>
        fetchAntigravityRateLimits({
          signal: options.signal,
          target: options.target,
          networkProxySettings: options.networkProxySettings
        })
    )
  )
}
