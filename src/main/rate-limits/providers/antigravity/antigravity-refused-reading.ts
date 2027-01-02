import type { ProviderRateLimits } from '#shared/agent-usage/rate-limits/rate-limit-types'
import type { AgyQuotaRefusal } from '../../../antigravity/accounts/agy-quota-group'
import { summarizeAntigravityBuckets } from './antigravity-usage-response'

// agy words a reset as a wait in whole seconds, counted from when Orca saw the refusal.
const REFUSAL_RESET_SKEW_MS = 60_000

/** Fills the bucket a newer refusal proves spent, when the refusal's reset picks out exactly one. */
export function withRefusedAntigravityBucket(
  reading: ProviderRateLimits,
  { group, resetsAt, turnEndedAt }: AgyQuotaRefusal
): ProviderRateLimits {
  const buckets = reading.buckets ?? []
  const refused = buckets.filter(
    (bucket) =>
      bucket.id?.startsWith(`${group}-`) &&
      bucket.resetsAt !== null &&
      Math.abs(bucket.resetsAt - resetsAt) <= REFUSAL_RESET_SKEW_MS
  )
  if (reading.updatedAt >= turnEndedAt || refused.length !== 1 || refused[0].usedPercent >= 100) {
    return reading
  }
  const filled = buckets.map((bucket) =>
    bucket === refused[0] ? { ...bucket, usedPercent: 100 } : bucket
  )
  return {
    ...reading,
    ...summarizeAntigravityBuckets(filled),
    buckets: filled,
    // Just enough to replace the saved copy: the refusal's time would make the other buckets look re-read.
    updatedAt: reading.updatedAt + 1
  }
}
