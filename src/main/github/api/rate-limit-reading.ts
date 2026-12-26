import { getRateLimit } from './rate-limit'
import {
  currentRateLimitReading,
  RECENT_READING_MS,
  type RateLimitBucketKind
} from './rate-limit-windows'

// Healthy enough that a guard would pass either way, even while other tools spend the same quota.
const AMPLE_BUDGET_FRACTION = 0.2

function hasAmpleBudget(bucket: RateLimitBucketKind): boolean {
  const reading = currentRateLimitReading(bucket)
  return (
    reading !== null &&
    Date.now() - reading.seenAt < RECENT_READING_MS &&
    reading.remaining >= reading.limit * AMPLE_BUDGET_FRACTION
  )
}

/** Before a budget guard: probes only when recent responses leave the guard's answer in doubt. */
export async function ensureRateLimitReading(
  buckets: readonly RateLimitBucketKind[]
): Promise<void> {
  if (!buckets.every(hasAmpleBudget)) {
    await getRateLimit()
  }
}
