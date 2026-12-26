import type { GitHubRateLimitBucket } from '../../../shared/github/api/rate-limit-types'

export type RateLimitBucketKind = 'core' | 'graphql' | 'search'
export type RateLimitReading = GitHubRateLimitBucket & { seenAt: number }

export const RECENT_READING_MS = 5 * 60_000
// GitHub reports one window's reset a second apart on different endpoints.
const SAME_WINDOW_SECONDS = 5

// One token can have several live windows per bucket, so a reading never replaces another window's.
const windows: Record<RateLimitBucketKind, RateLimitReading[]> = {
  core: [],
  graphql: [],
  search: []
}

function isLive(reading: RateLimitReading, now: number): boolean {
  return reading.resetAt * 1000 > now
}

export function recordRateLimitReading(
  bucket: RateLimitBucketKind,
  { limit, remaining, resetAt }: GitHubRateLimitBucket
): void {
  const now = Date.now()
  const reading = { limit, remaining, resetAt, seenAt: now }
  // A zero limit means unknown budget.
  if (limit <= 0 || !isLive(reading, now)) {
    return
  }
  windows[bucket] = [
    reading,
    ...windows[bucket].filter(
      (other) => isLive(other, now) && Math.abs(other.resetAt - resetAt) > SAME_WINDOW_SECONDS
    )
  ]
}

/** The healthiest window GitHub reported lately: a drained one must not pause reads another still
 *  serves, and the breaker cools down any endpoint that is refused. */
export function currentRateLimitReading(bucket: RateLimitBucketKind): RateLimitReading | null {
  const now = Date.now()
  const live = windows[bucket].filter((reading) => isLive(reading, now))
  const recent = live.filter((reading) => now - reading.seenAt < RECENT_READING_MS)
  return (recent.length > 0 ? recent : live.slice(0, 1)).reduce<RateLimitReading | null>(
    (best, reading) => (best && best.remaining >= reading.remaining ? best : reading),
    null
  )
}

/** Debits the window GitHub reported last, until its next response gives the true balance. */
export function debitRateLimitReading(bucket: RateLimitBucketKind, cost: number): void {
  const [latest, ...others] = windows[bucket]
  if (latest) {
    windows[bucket] = [{ ...latest, remaining: Math.max(0, latest.remaining - cost) }, ...others]
  }
}
