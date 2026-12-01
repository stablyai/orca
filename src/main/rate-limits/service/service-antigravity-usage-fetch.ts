import type { LocalAccountRuntimeTarget } from '../../../shared/agent-accounts/local-account-runtime'
import type { NetworkProxySettings } from '../../../shared/network/network-proxy'
import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import {
  settleSiblingProviderFetch,
  settleSiblingProviderResult,
  type SettledProviderResult
} from './service-sibling-provider-result'

export function hasKnownProvenanceChange(
  previous: ProviderRateLimits | null,
  fresh: ProviderRateLimits
): boolean {
  const previousProvenance = previous?.usageMetadata?.authProvenance
  const freshProvenance = fresh.usageMetadata?.authProvenance
  return (
    previousProvenance !== undefined &&
    freshProvenance !== undefined &&
    previousProvenance !== freshProvenance
  )
}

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

export function fetchSingleAntigravityReading(options: {
  signal: AbortSignal
  target: LocalAccountRuntimeTarget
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
      status: 'error'
    }))
}

export function resolveAntigravityCycleState(options: {
  antigravityEnabled: boolean
  antigravityFetchGated: boolean
  antigravitySettled: SettledProviderResult | null
  isEnabledNow: boolean
  generationMatches: boolean
  previous: ProviderRateLimits | null
  current: ProviderRateLimits | null
  hasProvenanceChange: (previous: ProviderRateLimits | null, fresh: ProviderRateLimits) => boolean
  applyStalePolicy: (
    fresh: ProviderRateLimits,
    previous: ProviderRateLimits | null
  ) => ProviderRateLimits
  onSettled: (reading: ProviderRateLimits) => void
}): ProviderRateLimits | null {
  const shouldApply =
    options.antigravityEnabled &&
    !options.antigravityFetchGated &&
    options.antigravitySettled !== null &&
    options.isEnabledNow &&
    options.generationMatches
  const reading =
    shouldApply && options.antigravitySettled
      ? settleSiblingProviderResult('antigravity', options.antigravitySettled)
      : null
  if (reading) {
    options.onSettled(reading)
  }
  if (!options.isEnabledNow) {
    return null
  }
  if (!reading) {
    return options.current
  }
  return options.hasProvenanceChange(options.previous, reading)
    ? reading
    : options.applyStalePolicy(reading, options.previous)
}
