import type { HostedReviewInfo } from '../../shared/source-control/hosted-review/hosted-review-contracts'
import type { CacheEntry } from './hosted-review-branch-cache-types'
import { bumpScopeGeneration } from './hosted-review-scope-generations'
import { retireInflightLookup } from './hosted-review-inflight-lookups'

export const hostedReviewBranchEntries = new Map<string, CacheEntry>()
export const BITBUCKET_CONNECTION_SCOPE = 'bitbucket-connection'

export function invalidateBitbucketHostedReviewCache(): void {
  bumpScopeGeneration(BITBUCKET_CONNECTION_SCOPE)
  for (const [key, entry] of hostedReviewBranchEntries) {
    if (entry.review?.provider === 'bitbucket') {
      hostedReviewBranchEntries.delete(key)
      retireInflightLookup(key)
    }
  }
}

export function needsBitbucketMergeability(review: HostedReviewInfo | null): boolean {
  return (
    review?.provider === 'bitbucket' &&
    (review.state === 'open' || review.state === 'draft') &&
    !review.bitbucketMergeability
  )
}
