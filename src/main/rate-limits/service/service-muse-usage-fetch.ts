import type { ProviderRateLimits } from '#shared/agent-usage/rate-limits/rate-limit-types'
import { withoutResetWindows } from '#shared/agent-usage/rate-limits/without-reset-windows'
import { isMuseUsageNotReported } from '#shared/agent-usage/status-copy/usage-waiting-for-cli'
import type { ActiveReadings } from './active-readings'
import { disabledUsageSnapshot, providerDisabledUsageSnapshot } from './disabled-usage-snapshot'
import type { FailureBackoff } from './failure-backoff'
import type { ProviderUsageGate } from './provider-usage-gate'
import { applyStalePolicy, withFetchingStatus } from './service-result-policy'
import {
  settleSiblingProviderFetch,
  settleSiblingProviderResult,
  type SettledProviderResult
} from './service-sibling-provider-result'
import { MAX_POLL_MS } from './service-types'

export type MuseUsageAccount = {
  generation: number
  lastActiveAccountId: string | null | undefined
}

export function resolveMuseDisabledSnapshot(
  previous: ProviderRateLimits | null,
  hasDisabledMuseOverride: boolean
): ProviderRateLimits {
  return hasDisabledMuseOverride
    ? (previous ?? disabledUsageSnapshot('muse'))
    : providerDisabledUsageSnapshot('muse')
}

/** Keeps the same login's weekly figure until it resets; an unknown login or reset time keeps nothing. */
export function withEarlierMuseWeekly(
  fresh: ProviderRateLimits,
  previous: ProviderRateLimits | null,
  now = Date.now()
): ProviderRateLimits {
  const login = fresh.usageMetadata?.authProvenance
  const resetsAt = previous?.weekly?.resetsAt
  if (!previous || !login || login !== previous.usageMetadata?.authProvenance) {
    return fresh
  }
  return resetsAt && resetsAt > now
    ? {
        ...fresh,
        weekly: previous.weekly,
        planType: previous.planType,
        updatedAt: previous.updatedAt
      }
    : fresh
}

/** Drops a kept weekly figure once it resets, without waiting for the next poll. */
export function withoutExpiredMuseWeekly(
  reading: ProviderRateLimits | null
): ProviderRateLimits | null {
  return reading && isMuseUsageNotReported(reading)
    ? withoutResetWindows(reading, Date.now())
    : reading
}

/** Wakes once when the kept weekly figure resets. */
export class MuseWeeklyExpiry {
  private reading: ProviderRateLimits | null = null
  private timer: ReturnType<typeof setTimeout> | undefined

  watch(reading: ProviderRateLimits | null, onExpired: () => void): void {
    if (reading === this.reading) {
      return
    }
    this.stop()
    this.reading = reading
    const resetsAt = reading && isMuseUsageNotReported(reading) ? reading.weekly?.resetsAt : null
    if (resetsAt && Number.isFinite(resetsAt)) {
      this.schedule(resetsAt, onExpired)
    }
  }

  stop(): void {
    clearTimeout(this.timer)
    // Forgotten so a restarted service re-arms for the same reading.
    this.reading = null
  }

  private schedule(resetsAt: number, onExpired: () => void): void {
    const remaining = Math.max(0, resetsAt - Date.now())
    const delay = Math.min(remaining, MAX_POLL_MS)
    this.timer = setTimeout(() => {
      if (Date.now() < resetsAt) {
        this.schedule(resetsAt, onExpired)
        return
      }
      onExpired()
    }, delay)
    this.timer.unref?.()
  }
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
    return resolveMuseDisabledSnapshot(
      options.aborted ? null : options.beforeFetch,
      options.hasDisabledMuseOverride
    )
  }
  if (!shouldApply) {
    return options.current
  }
  const { beforeFetch } = options
  const isKeptReading =
    isMuseUsageNotReported(muse) || (beforeFetch !== null && isMuseUsageNotReported(beforeFetch))
  return muse.status === 'error' && isKeptReading
    ? withEarlierMuseWeekly(muse, beforeFetch)
    : options.applyStalePolicy(muse, beforeFetch)
}

export function startMuseUsageFetch(options: {
  signal: AbortSignal
  enabled: boolean
  previous: ProviderRateLimits | null
  hasDisabledMuseOverride: boolean
  withFetchingStatus: (previous: ProviderRateLimits | null) => ProviderRateLimits
  onBeforeFetch: (beforeFetch: ProviderRateLimits) => void
}): Promise<SettledProviderResult> {
  const beforeFetch = options.enabled
    ? options.withFetchingStatus(options.previous)
    : resolveMuseDisabledSnapshot(options.previous, options.hasDisabledMuseOverride)
  if (beforeFetch !== options.previous) {
    options.onBeforeFetch(beforeFetch)
  }
  return prepareMuseUsageFetch(options.signal, options.enabled, beforeFetch)
}

export function prepareMuseUsageFetch(
  signal: AbortSignal,
  enabled: boolean,
  previous: ProviderRateLimits
) {
  return settleSiblingProviderFetch(
    enabled
      ? import('../providers/muse/muse-usage-fetcher').then(({ fetchMuseRateLimits }) =>
          fetchMuseRateLimits({ signal, previous })
        )
      : Promise.resolve(previous)
  )
}

export async function runMuseUsageCycle(options: {
  signal: AbortSignal
  gate: ProviderUsageGate
  readings: ActiveReadings
  backoff: FailureBackoff
  muse: MuseUsageAccount
}): Promise<void> {
  const { signal, gate, readings, backoff, muse } = options
  if (signal.aborted || !gate.isEnabled('muse')) {
    return
  }
  const museBeforeFetch = readings.current.muse
  const museProviderSignal = gate.signal('muse')
  const museGeneration = muse.generation
  const settled = await startMuseUsageFetch({
    signal: AbortSignal.any([signal, museProviderSignal]),
    enabled: true,
    previous: museBeforeFetch,
    hasDisabledMuseOverride: gate.hasDisabledMuseOverride(),
    withFetchingStatus: (prev) => withFetchingStatus(prev, 'muse'),
    onBeforeFetch: (reading) => readings.set('muse', reading)
  })
  if (signal.aborted) {
    return
  }
  const next = resolveMuseCycleState({
    museEnabledAtStart: true,
    museEnabledNow: gate.isEnabled('muse'),
    aborted: museProviderSignal.aborted || museGeneration !== muse.generation,
    settled,
    beforeFetch: museBeforeFetch,
    current: readings.current.muse,
    hasDisabledMuseOverride: gate.hasDisabledMuseOverride(),
    applyStalePolicy,
    onSettled: (reading) => backoff.track('muse', reading)
  })
  if (next !== readings.current.muse) {
    readings.set('muse', next)
  }
}
