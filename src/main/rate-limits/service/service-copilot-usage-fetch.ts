import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import { providerDisabledUsageSnapshot } from './disabled-usage-snapshot'
import { hasKnownProvenanceChange } from './service-result-policy'
import {
  settleSiblingProviderFetch,
  settleSiblingProviderResult,
  type SettledProviderResult
} from './service-sibling-provider-result'

export type CopilotUsageHost = {
  isEnabled: () => boolean
  providerSignal: () => AbortSignal
  getCurrent: () => ProviderRateLimits | null
  setCurrent: (copilot: ProviderRateLimits | null) => void
  getConfigured: () => boolean
  setConfigured: (configured: boolean) => void
  withFetchingStatus: (previous: ProviderRateLimits | null) => ProviderRateLimits
  applyStalePolicy: (
    fresh: ProviderRateLimits,
    previous: ProviderRateLimits | null
  ) => ProviderRateLimits
  trackFailureStreak: (reading: ProviderRateLimits) => void
}

export type CopilotUsageFetchTask = {
  promise: Promise<SettledProviderResult>
  abort: () => void
  resolve: (settled: SettledProviderResult) => ProviderRateLimits | null
}

export function startCopilotUsageFetch(
  host: CopilotUsageHost,
  signal: AbortSignal
): CopilotUsageFetchTask {
  const enabledAtStart = host.isEnabled()
  const providerSignal = host.providerSignal()
  const previous = host.getCurrent()
  const cycle = new AbortController()
  const fetchSignal = AbortSignal.any([signal, providerSignal, cycle.signal])
  const beforeFetch = enabledAtStart
    ? host.withFetchingStatus(previous)
    : providerDisabledUsageSnapshot('copilot')
  if (beforeFetch !== previous) {
    host.setCurrent(beforeFetch)
  }
  const promise = settleSiblingProviderFetch(
    enabledAtStart
      ? import('../providers/copilot/copilot-fetcher').then(async ({ fetchCopilotRateLimits }) => {
          if (fetchSignal.aborted) {
            return providerDisabledUsageSnapshot('copilot')
          }
          const result = await fetchCopilotRateLimits({ signal: fetchSignal })
          if (!fetchSignal.aborted) {
            host.setConfigured(result.configured)
          }
          return result.rateLimits
        })
      : Promise.resolve(beforeFetch)
  )
  return {
    promise,
    abort: () => cycle.abort(),
    resolve: (settled) => {
      const enabledNow = host.isEnabled()
      const shouldApply = enabledAtStart && enabledNow && !providerSignal.aborted
      const copilot = settleSiblingProviderResult('copilot', settled)
      if (shouldApply) {
        host.trackFailureStreak(copilot)
      }
      if (!enabledNow) {
        return providerDisabledUsageSnapshot('copilot')
      }
      if (!shouldApply) {
        return host.getCurrent()
      }
      return hasKnownProvenanceChange(previous, copilot)
        ? copilot
        : host.applyStalePolicy(copilot, previous)
    }
  }
}

export async function runCopilotOnlyUsageCycle(
  host: CopilotUsageHost,
  signal: AbortSignal,
  options?: { force?: boolean }
): Promise<void> {
  if (signal.aborted || (!options?.force && !host.isEnabled())) {
    return
  }
  const providerSignal = host.providerSignal()
  const copilotSignal = options?.force ? signal : AbortSignal.any([signal, providerSignal])
  const isCancelled = (): boolean =>
    signal.aborted || (!options?.force && (providerSignal.aborted || !host.isEnabled()))
  const { fetchCopilotRateLimits } = await import('../providers/copilot/copilot-fetcher')
  if (isCancelled()) {
    return
  }
  const previous = host.getCurrent()
  host.setCurrent(host.withFetchingStatus(previous))
  const result = await fetchCopilotRateLimits({ signal: copilotSignal }).catch((err) => ({
    configured: host.getConfigured(),
    rateLimits: {
      provider: 'copilot' as const,
      session: null,
      weekly: null,
      monthly: null,
      buckets: [],
      updatedAt: Date.now(),
      error: err instanceof Error ? err.message : 'Unknown error',
      status: 'error' as const
    }
  }))
  if (isCancelled()) {
    return
  }
  host.setConfigured(result.configured)
  host.trackFailureStreak(result.rateLimits)
  host.setCurrent(
    hasKnownProvenanceChange(previous, result.rateLimits)
      ? result.rateLimits
      : host.applyStalePolicy(result.rateLimits, previous)
  )
}
