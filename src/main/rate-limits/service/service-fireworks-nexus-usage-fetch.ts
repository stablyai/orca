import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import { providerDisabledUsageSnapshot } from './disabled-usage-snapshot'
import {
  settleSiblingProviderFetch,
  settleSiblingProviderResult,
  type SettledProviderResult
} from './service-sibling-provider-result'

type FireworksNexusFetchOutcome = {
  settled: SettledProviderResult
  skipped: boolean
}

/** Start one background Nexus probe; disabled and held readings settle without spawning. */
export function startFireworksNexusUsageFetch(options: {
  signal: AbortSignal
  enabled: boolean
  rateLimitedUntilMs?: number
  previous: ProviderRateLimits | null
}): Promise<FireworksNexusFetchOutcome> {
  if (!options.enabled) {
    return Promise.resolve({
      settled: { status: 'fulfilled', value: providerDisabledUsageSnapshot('fireworks-nexus') },
      skipped: true
    })
  }
  // Respect an active Retry-After hold unless this refresh was forced.
  if (options.rateLimitedUntilMs && Date.now() < options.rateLimitedUntilMs) {
    return Promise.resolve({
      settled: {
        status: 'fulfilled',
        value: options.previous ?? providerDisabledUsageSnapshot('fireworks-nexus')
      },
      skipped: true
    })
  }
  return settleSiblingProviderFetch(
    import('../providers/fireworks-nexus/fireworks-nexus-fetcher').then(
      ({ fetchFireworksNexusUsage }) =>
        options.signal.aborted
          ? providerDisabledUsageSnapshot('fireworks-nexus')
          : fetchFireworksNexusUsage({ signal: options.signal })
    )
  ).then((settled) => ({ settled, skipped: false }))
}

export function resolveFireworksNexusCycleState(options: {
  enabledNow: boolean
  aborted: boolean
  skipped: boolean
  settled: SettledProviderResult
  beforeFetch: ProviderRateLimits | null
  current: ProviderRateLimits | null
  applyStalePolicy: (
    fresh: ProviderRateLimits,
    previous: ProviderRateLimits | null
  ) => ProviderRateLimits
  onSettled: (reading: ProviderRateLimits) => void
}): ProviderRateLimits | null {
  if (!options.enabledNow) {
    return providerDisabledUsageSnapshot('fireworks-nexus')
  }
  if (options.skipped || options.aborted) {
    return options.current
  }
  const reading = settleSiblingProviderResult('fireworks-nexus', options.settled)
  options.onSettled(reading)
  return options.applyStalePolicy(reading, options.beforeFetch)
}
