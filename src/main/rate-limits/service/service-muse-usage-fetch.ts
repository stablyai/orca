import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { MuseQuotaProbeSettings } from '../../../shared/agent-usage/rate-limits/muse-quota-probe-settings'
import { disabledUsageSnapshot, providerDisabledUsageSnapshot } from './disabled-usage-snapshot'
import {
  settleSiblingProviderFetch,
  settleSiblingProviderResult,
  type SettledProviderResult
} from './service-sibling-provider-result'

export function resolveMuseDisabledSnapshot(
  previous: ProviderRateLimits | null,
  hasDisabledMuseOverride: boolean
): ProviderRateLimits {
  return hasDisabledMuseOverride
    ? (previous ?? disabledUsageSnapshot('muse'))
    : providerDisabledUsageSnapshot('muse')
}

export function resolveMuseCycleState(options: {
  museEnabledAtStart: boolean
  museEnabledNow: boolean
  aborted: boolean
  settled: SettledProviderResult
  beforeFetch: ProviderRateLimits | null
  current: ProviderRateLimits | null
  hasDisabledMuseOverride: boolean
  applyStalePolicy: (
    fresh: ProviderRateLimits,
    previous: ProviderRateLimits | null
  ) => ProviderRateLimits
  onSettled: (reading: ProviderRateLimits) => void
}): ProviderRateLimits | null {
  const shouldApply = options.museEnabledAtStart && options.museEnabledNow && !options.aborted
  const muse = settleSiblingProviderResult('muse', options.settled)
  if (shouldApply) {
    options.onSettled(muse)
  }
  if (!options.museEnabledNow) {
    return resolveMuseDisabledSnapshot(options.beforeFetch, options.hasDisabledMuseOverride)
  }
  return shouldApply ? options.applyStalePolicy(muse, options.beforeFetch) : options.current
}

export type MuseUsageFetchTask = {
  promise: Promise<SettledProviderResult>
  abort: () => void
  resolve: (settled: SettledProviderResult) => ProviderRateLimits | null
}

export function startMuseUsageFetch(
  host: MuseOnlyCycleHost,
  signal: AbortSignal,
  hasDisabledMuseOverride: boolean
): MuseUsageFetchTask {
  const enabledAtStart = host.isEnabled()
  const providerSignal = host.providerSignal()
  const previous = host.getCurrent()
  const cycle = new AbortController()
  const beforeFetch = enabledAtStart
    ? host.withFetchingStatus(previous)
    : resolveMuseDisabledSnapshot(previous, hasDisabledMuseOverride)
  if (beforeFetch !== previous) {
    host.setCurrent(beforeFetch)
  }
  const promise = prepareMuseUsageFetch(
    AbortSignal.any([signal, providerSignal, cycle.signal]),
    enabledAtStart,
    beforeFetch,
    host.getProbeSettings(),
    previous
  )
  return {
    promise,
    abort: () => cycle.abort(),
    resolve: (settled) =>
      resolveMuseCycleState({
        museEnabledAtStart: enabledAtStart,
        museEnabledNow: host.isEnabled(),
        aborted: providerSignal.aborted,
        settled,
        beforeFetch: previous,
        current: host.getCurrent(),
        hasDisabledMuseOverride,
        applyStalePolicy: host.applyStalePolicy,
        onSettled: host.onSettled
      })
  }
}

export function prepareMuseUsageFetch(
  signal: AbortSignal,
  enabled: boolean,
  previous: ProviderRateLimits,
  probeSettings?: MuseQuotaProbeSettings,
  previousReading?: ProviderRateLimits | null,
  allowProbe = false,
  passiveOnly = false
) {
  return settleSiblingProviderFetch(
    enabled
      ? import('../providers/muse/muse-usage-fetcher').then(({ fetchMuseRateLimits }) =>
          fetchMuseRateLimits({
            signal,
            probeSettings,
            allowProbe,
            passiveOnly,
            previousReading: previousReading ?? previous
          })
        )
      : Promise.resolve(previous)
  )
}

export type MuseOnlyCycleHost = {
  isEnabled: () => boolean
  providerSignal: () => AbortSignal
  getCurrent: () => ProviderRateLimits | null
  setCurrent: (reading: ProviderRateLimits) => void
  getProbeSettings: () => MuseQuotaProbeSettings | undefined
  withFetchingStatus: (previous: ProviderRateLimits | null) => ProviderRateLimits
  applyStalePolicy: (
    fresh: ProviderRateLimits,
    previous: ProviderRateLimits | null
  ) => ProviderRateLimits
  onSettled: (reading: ProviderRateLimits) => void
}

export async function runMuseOnlyUsageCycle(
  host: MuseOnlyCycleHost,
  signal: AbortSignal,
  options?: { force?: boolean; allowProbe?: boolean }
): Promise<void> {
  if (signal.aborted || (!options?.force && !host.isEnabled())) {
    return
  }
  const providerSignal = host.providerSignal()
  const fetchSignal = options?.force ? signal : AbortSignal.any([signal, providerSignal])
  const stillValid = () =>
    !signal.aborted && (options?.force || (!providerSignal.aborted && host.isEnabled()))
  const previous = host.getCurrent()
  const beforeFetch = host.withFetchingStatus(previous)
  if (beforeFetch !== previous) {
    host.setCurrent(beforeFetch)
  }
  const settled = await prepareMuseUsageFetch(
    fetchSignal,
    true,
    beforeFetch,
    host.getProbeSettings(),
    previous,
    options?.allowProbe === true,
    options?.force === true && options.allowProbe !== true
  )
  if (!stillValid()) {
    return
  }
  const muse = settleSiblingProviderResult('muse', settled)
  host.onSettled(muse)
  host.setCurrent(host.applyStalePolicy(muse, previous))
}
