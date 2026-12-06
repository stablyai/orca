import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import { providerDisabledUsageSnapshot } from './disabled-usage-snapshot'
import { hasKnownProvenanceChange, withoutResetWindows } from './service-result-policy'
import {
  settleSiblingProviderFetch,
  settleSiblingProviderResult,
  type SettledProviderResult
} from './service-sibling-provider-result'

export type MistralVibeUsageHost = {
  isEnabled: () => boolean
  providerSignal: () => AbortSignal
  /** Mistral asked to wait (Retry-After) and this refresh was not forced. */
  isHeld: (previous: ProviderRateLimits | null) => boolean
  getCurrent: () => ProviderRateLimits | null
  setCurrent: (mistralVibe: ProviderRateLimits | null) => void
  withFetchingStatus: (previous: ProviderRateLimits | null) => ProviderRateLimits
  applyStalePolicy: (
    fresh: ProviderRateLimits,
    previous: ProviderRateLimits | null
  ) => ProviderRateLimits
  trackFailureStreak: (reading: ProviderRateLimits) => void
}

export type MistralVibeUsageFetchTask = {
  /** Null while Mistral's Retry-After holds: another provider's cycle must not extend the hold. */
  promise: Promise<SettledProviderResult> | null
  /** Cancels the request and restores the reading a published fetching status replaced. */
  abort: () => void
  resolve: (settled: SettledProviderResult | null) => ProviderRateLimits | null
}

export function startMistralVibeUsageFetch(
  host: MistralVibeUsageHost,
  signal: AbortSignal
): MistralVibeUsageFetchTask {
  const enabledAtStart = host.isEnabled()
  const providerSignal = host.providerSignal()
  const previous = host.getCurrent()
  const cycle = new AbortController()
  const held = enabledAtStart && host.isHeld(previous)
  let published = false
  let promise: Promise<SettledProviderResult> | null = null
  if (!enabledAtStart) {
    const disabled = providerDisabledUsageSnapshot('mistral-vibe')
    if (disabled !== previous) {
      host.setCurrent(disabled)
    }
    promise = Promise.resolve({ status: 'fulfilled', value: disabled })
  } else if (!held) {
    host.setCurrent(host.withFetchingStatus(previous))
    published = true
    const fetchSignal = AbortSignal.any([signal, providerSignal, cycle.signal])
    promise = settleSiblingProviderFetch(
      import('../providers/mistral-vibe/mistral-vibe-usage-fetcher').then(
        ({ fetchMistralVibeRateLimits }) => fetchMistralVibeRateLimits({ signal: fetchSignal })
      )
    )
  }
  return {
    promise,
    abort: () => {
      cycle.abort()
      if (published && host.getCurrent()?.status === 'fetching') {
        host.setCurrent(previous)
      }
    },
    resolve: (settled) => {
      if (!host.isEnabled()) {
        return providerDisabledUsageSnapshot('mistral-vibe')
      }
      const current = host.getCurrent()
      if (settled === null) {
        // A Retry-After hold can outlast the month; drop windows whose reset already passed.
        return current && withoutResetWindows(current, Date.now())
      }
      if (!enabledAtStart || providerSignal.aborted) {
        return current
      }
      const reading = settleSiblingProviderResult('mistral-vibe', settled)
      host.trackFailureStreak(reading)
      // A different credential's reading must not stand in for this one's failure.
      return hasKnownProvenanceChange(previous, reading)
        ? reading
        : host.applyStalePolicy(reading, previous)
    }
  }
}
