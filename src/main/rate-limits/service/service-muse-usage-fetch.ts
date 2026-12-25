import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import { withoutResetWindows } from '../../../shared/agent-usage/rate-limits/without-reset-windows'
import { isMuseUsageNotReported } from '../../../shared/agent-usage/status-copy/usage-waiting-for-cli'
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
    if (resetsAt) {
      this.timer = setTimeout(onExpired, Math.max(0, resetsAt - Date.now()))
      this.timer.unref?.()
    }
  }

  stop(): void {
    clearTimeout(this.timer)
    // Forgotten so a restarted service re-arms for the same reading.
    this.reading = null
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
    return resolveMuseDisabledSnapshot(options.beforeFetch, options.hasDisabledMuseOverride)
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
