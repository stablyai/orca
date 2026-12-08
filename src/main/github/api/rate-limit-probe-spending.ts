import type { GitHubRateLimitSnapshot } from '../../../shared/github/api/rate-limit-types'

/** Keep concurrent local debits without charging spends the server already saw twice. */
export function retainRateLimitProbeSpending(
  snapshot: GitHubRateLimitSnapshot,
  beforeProbe: GitHubRateLimitSnapshot | null,
  current: GitHubRateLimitSnapshot | null
): void {
  if (!beforeProbe || !current) {
    return
  }
  for (const bucket of ['core', 'search', 'graphql'] as const) {
    const spent = current[bucket]
    if (
      spent.resetAt === snapshot[bucket].resetAt &&
      spent.remaining < beforeProbe[bucket].remaining
    ) {
      snapshot[bucket].remaining = Math.min(snapshot[bucket].remaining, spent.remaining)
    }
  }
}
