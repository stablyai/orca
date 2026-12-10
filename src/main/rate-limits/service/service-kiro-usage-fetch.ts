import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import { providerDisabledUsageSnapshot } from './disabled-usage-snapshot'
import { hasKnownProvenanceChange } from './service-result-policy'
import {
  settleSiblingProviderFetch,
  settleSiblingProviderResult,
  type SettledProviderResult
} from './service-sibling-provider-result'

export type KiroUsageHost = {
  isEnabled: () => boolean
  providerSignal: () => AbortSignal
  getCurrent: () => ProviderRateLimits | null
  setCurrent: (kiro: ProviderRateLimits | null) => void
  getConfigured: () => boolean
  setConfigured: (configured: boolean) => void
  withFetchingStatus: (previous: ProviderRateLimits | null) => ProviderRateLimits
  applyStalePolicy: (
    fresh: ProviderRateLimits,
    previous: ProviderRateLimits | null
  ) => ProviderRateLimits
  trackFailureStreak: (reading: ProviderRateLimits) => void
}

export type KiroUsageFetchTask = {
  promise: Promise<SettledProviderResult>
  abort: () => void
  restoreIfAborted: () => void
  resolve: (settled: SettledProviderResult) => ProviderRateLimits | null
}

export function startKiroUsageFetch(
  host: KiroUsageHost,
  signal: AbortSignal,
  options?: { force?: boolean; rateLimitedUntilMs?: number }
): KiroUsageFetchTask {
  const enabledAtStart = host.isEnabled()
  const providerSignal = host.providerSignal()
  const previous = host.getCurrent()
  const rateLimited =
    enabledAtStart &&
    !options?.force &&
    typeof options?.rateLimitedUntilMs === 'number' &&
    options.rateLimitedUntilMs > Date.now()
  const cycle = new AbortController()
  const fetchSignal = AbortSignal.any([signal, providerSignal, cycle.signal])
  const beforeFetch = !enabledAtStart
    ? providerDisabledUsageSnapshot('kiro')
    : rateLimited
      ? previous
      : host.withFetchingStatus(previous)
  if (beforeFetch !== previous) {
    host.setCurrent(beforeFetch)
  }
  const promise = settleSiblingProviderFetch(
    !enabledAtStart || rateLimited
      ? Promise.resolve(beforeFetch ?? providerDisabledUsageSnapshot('kiro'))
      : import('../providers/kiro/kiro-usage-fetcher').then(async ({ fetchKiroRateLimits }) => {
          if (fetchSignal.aborted) {
            return providerDisabledUsageSnapshot('kiro')
          }
          const result = await fetchKiroRateLimits({ signal: fetchSignal })
          if (!fetchSignal.aborted) {
            host.setConfigured(result.configured)
          }
          return result.rateLimits
        })
  )
  return {
    promise,
    abort: () => cycle.abort(),
    restoreIfAborted: () => {
      if (
        enabledAtStart &&
        !rateLimited &&
        beforeFetch !== previous &&
        host.getCurrent() === beforeFetch
      ) {
        host.setCurrent(host.isEnabled() ? previous : providerDisabledUsageSnapshot('kiro'))
      }
    },
    resolve: (settled) => {
      const enabledNow = host.isEnabled()
      if (!enabledNow) {
        return providerDisabledUsageSnapshot('kiro')
      }
      if (rateLimited) {
        return host.getCurrent()
      }
      const shouldApply = enabledAtStart && !providerSignal.aborted
      const kiro = settleSiblingProviderResult('kiro', settled)
      if (shouldApply) {
        host.trackFailureStreak(kiro)
      }
      if (!shouldApply) {
        return host.getCurrent()
      }
      return hasKnownProvenanceChange(previous, kiro) ? kiro : host.applyStalePolicy(kiro, previous)
    }
  }
}

export async function runKiroOnlyUsageCycle(
  host: KiroUsageHost,
  signal: AbortSignal,
  options?: { force?: boolean }
): Promise<void> {
  if (signal.aborted || (!options?.force && !host.isEnabled())) {
    return
  }
  const providerSignal = host.providerSignal()
  const kiroSignal = options?.force ? signal : AbortSignal.any([signal, providerSignal])
  const isCancelled = (): boolean =>
    signal.aborted || (!options?.force && (providerSignal.aborted || !host.isEnabled()))
  const { fetchKiroRateLimits } = await import('../providers/kiro/kiro-usage-fetcher')
  if (isCancelled()) {
    return
  }
  const previous = host.getCurrent()
  host.setCurrent(host.withFetchingStatus(previous))
  const result = await fetchKiroRateLimits({ signal: kiroSignal }).catch((err) => ({
    configured: host.getConfigured(),
    rateLimits: {
      provider: 'kiro' as const,
      session: null,
      weekly: null,
      monthly: null,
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
