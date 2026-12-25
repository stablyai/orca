import type { GitHubRateLimitSnapshot } from '../../../shared/github/api/rate-limit-types'
import { getRateLimit, lastRateLimitReading, type RateLimitBucketKind } from './rate-limit'

// Healthy enough that a guard would pass either way, unless something outside Orca drains it before the background probe lands.
const AMPLE_BUDGET_MAX_AGE_MS = 5 * 60_000
const AMPLE_BUDGET_FRACTION = 0.2

function hasAmpleBudget(
  reading: GitHubRateLimitSnapshot,
  buckets: readonly RateLimitBucketKind[]
): boolean {
  const now = Date.now()
  return (
    now - reading.fetchedAt < AMPLE_BUDGET_MAX_AGE_MS &&
    buckets.every((bucket) => {
      const { limit, remaining, resetAt } = reading[bucket]
      return limit > 0 && resetAt * 1000 > now && remaining >= limit * AMPLE_BUDGET_FRACTION
    })
  )
}

/** Before a budget guard: waits for a current reading only when the last one leaves the guard's answer in doubt. */
export async function ensureRateLimitReading(
  buckets: readonly RateLimitBucketKind[]
): Promise<void> {
  const last = lastRateLimitReading()
  const current = getRateLimit()
  if (!last || !hasAmpleBudget(last, buckets)) {
    await current
  }
}
