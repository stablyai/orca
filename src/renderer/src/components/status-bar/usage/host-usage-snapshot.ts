import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { hasUsageData } from '../../../../../shared/agent-usage/display/usage-provider-windows'
import type { HostUsageRow } from './host-usage-rows'

type UsageProvider = ProviderRateLimits['provider']

// Matches the existing rate-limit refresh freshness threshold.
const SAVED_USAGE_STALE_MS = 30 * 60_000
const HOST_CLOCK_SKEW_MS = 30_000

/** A cached active reading can predate the refresh by hours. Only use a nearby host clock. */
export function hostUsageReferenceTime(updatedAt: number, now: number): number {
  return Math.abs(updatedAt - now) <= HOST_CLOCK_SKEW_MS ? updatedAt : now
}

export function hostUsageClockTimes(
  readings: readonly ProviderRateLimits[]
): (number | null | undefined)[] {
  return readings.flatMap((reading) => [
    ...[
      reading.session,
      reading.weekly,
      reading.fableWeekly,
      reading.monthly,
      ...(reading.buckets ?? [])
    ].map((window) => window?.resetsAt),
    (reading.rateLimitResetCredits?.availableCount ?? 0) > 0
      ? reading.rateLimitResetCredits?.nextExpiresAt
      : null,
    reading.updatedAt ? reading.updatedAt - HOST_CLOCK_SKEW_MS : null,
    reading.updatedAt ? reading.updatedAt + SAVED_USAGE_STALE_MS : null
  ])
}

function emptyReading(
  provider: UsageProvider,
  status: 'fetching' | 'unavailable'
): ProviderRateLimits {
  return { provider, session: null, weekly: null, updatedAt: 0, error: null, status }
}

// Reuse sanitized snapshots while their expired-window set stays the same.
const resetReadingCache = new WeakMap<
  ProviderRateLimits,
  { mask: string; limits: ProviderRateLimits }
>()

export function snapshotPresentation(
  provider: UsageProvider,
  reading: ProviderRateLimits | null,
  fetching: boolean,
  now: number,
  checkAccountFreshness = true
): Pick<
  HostUsageRow,
  'limits' | 'lastUpdatedAt' | 'snapshotState' | 'resetReading' | 'creditsExpired'
> {
  const updatedAt =
    reading?.updatedAt && Number.isFinite(reading.updatedAt) ? reading.updatedAt : null
  const failed = Boolean(
    checkAccountFreshness && reading && (reading.status === 'error' || reading.error)
  )
  const hasObservation = Boolean(
    reading && (hasUsageData(reading) || reading.rateLimitResetCredits != null)
  )
  const stale = Boolean(
    checkAccountFreshness &&
    reading &&
    hasObservation &&
    (!updatedAt || updatedAt > now + HOST_CLOCK_SKEW_MS || now - updatedAt >= SAVED_USAGE_STALE_MS)
  )
  const unavailable = Boolean(
    checkAccountFreshness && reading && reading.status === 'unavailable' && hasObservation
  )
  const expired = (window: { resetsAt: number | null } | null | undefined) =>
    !!window && typeof window.resetsAt === 'number' && window.resetsAt <= now
  const resetMask = reading
    ? [
        reading.session,
        reading.weekly,
        reading.fableWeekly,
        reading.monthly,
        ...(reading.buckets ?? [])
      ]
        .map((window) => (expired(window) ? '1' : '0'))
        .join('')
    : ''
  const anyReset = resetMask.includes('1')
  const credits = reading?.rateLimitResetCredits
  const creditsExpired = Boolean(
    checkAccountFreshness &&
    !failed &&
    !unavailable &&
    !stale &&
    credits &&
    credits.availableCount > 0 &&
    typeof credits.nextExpiresAt === 'number' &&
    credits.nextExpiresAt <= now
  )
  const presentationMask = `${resetMask}:${creditsExpired}`
  const snapshotState =
    failed && !reading?.usageMetadata?.ownerNotSetUp
      ? 'error'
      : unavailable
        ? 'unavailable'
        : stale
          ? 'stale'
          : anyReset
            ? 'reset'
            : null
  let current: ProviderRateLimits | null = null
  if (reading && !failed && !unavailable && !stale) {
    if (!anyReset && !creditsExpired) {
      current = reading
    } else {
      const cached = resetReadingCache.get(reading)
      if (cached?.mask === presentationMask) {
        current = cached.limits
      } else {
        current = {
          ...reading,
          ...(creditsExpired ? { rateLimitResetCredits: null } : {}),
          session: expired(reading.session) ? null : reading.session,
          weekly: expired(reading.weekly) ? null : reading.weekly,
          ...(reading.fableWeekly
            ? { fableWeekly: expired(reading.fableWeekly) ? null : reading.fableWeekly }
            : {}),
          ...(reading.monthly
            ? { monthly: expired(reading.monthly) ? null : reading.monthly }
            : {}),
          ...(reading.buckets
            ? { buckets: reading.buckets.filter((bucket) => !expired(bucket)) }
            : {})
        }
        resetReadingCache.set(reading, { mask: presentationMask, limits: current })
      }
    }
  }
  return {
    limits: current ?? {
      ...emptyReading(provider, fetching ? 'fetching' : 'unavailable'),
      usageMetadata: reading?.usageMetadata,
      ...(failed ? { status: fetching ? 'fetching' : 'error', error: reading?.error ?? null } : {})
    },
    lastUpdatedAt: updatedAt,
    resetReading: anyReset && !failed && !unavailable ? reading : null,
    creditsExpired,
    snapshotState
  }
}
