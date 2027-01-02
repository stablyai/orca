import { providerDisabledUsageSnapshot } from './disabled-usage-snapshot'
import type { ActiveReadings } from './active-readings'
import type { FailureBackoff } from './failure-backoff'
import type { ProviderUsageGate } from './provider-usage-gate'
import { applyStalePolicy, withFetchingStatus } from './service-result-policy'
import {
  settleSiblingProviderFetch,
  settleSiblingProviderResult
} from './service-sibling-provider-result'

/** A person's Radius refresh: re-reads Pi's login and the gateway, never Pi's refresh token. */
export async function runRadiusUsageCycle(options: {
  signal: AbortSignal
  gate: ProviderUsageGate
  readings: ActiveReadings
  backoff: FailureBackoff
}): Promise<void> {
  const { signal, gate, readings, backoff } = options
  if (signal.aborted || !gate.isEnabled('radius')) {
    return
  }
  const providerSignal = gate.signal('radius')
  const fetchSignal = AbortSignal.any([signal, providerSignal])
  const before = readings.current.radius
  readings.set('radius', withFetchingStatus(before, 'radius'))
  const settled = await settleSiblingProviderFetch(
    import('../providers/radius/radius-fetcher').then(({ fetchRadiusRateLimits }) =>
      fetchSignal.aborted
        ? providerDisabledUsageSnapshot('radius')
        : fetchRadiusRateLimits({ signal: fetchSignal })
    )
  )
  if (signal.aborted || providerSignal.aborted || !gate.isEnabled('radius')) {
    return
  }
  const reading = settleSiblingProviderResult('radius', settled)
  backoff.track('radius', reading)
  readings.set('radius', applyStalePolicy(reading, before))
}
