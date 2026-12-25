import type { HostedReviewInfo } from '../../../../../shared/source-control/hosted-review/hosted-review-contracts'
import type { HostedReviewCacheEntry } from './hosted-review-cache-state'
import { hostedReviewRefreshIdentity } from './hosted-review-refresh-guard'

type Entry = HostedReviewCacheEntry<HostedReviewInfo>

export function retainUnavailableBitbucketBuilds(entry: Entry, previous: Entry | undefined): Entry {
  const review = entry.data
  if (review?.provider !== 'bitbucket') {
    return entry
  }
  const sameReview =
    previous?.data?.provider === 'bitbucket' &&
    hostedReviewRefreshIdentity(review) === hostedReviewRefreshIdentity(previous.data)
  const fresh =
    Boolean(review.headSha?.trim()) &&
    Boolean(review.bitbucketBuilds) &&
    (entry.providerReadGeneration ?? 0) > (previous?.providerReadGeneration ?? 0)
  if (
    Boolean(review.headSha?.trim()) &&
    Boolean(review.bitbucketBuilds) &&
    review.bitbucketBuilds?.readState !== 'unavailable' &&
    !(sameReview && previous?.data?.bitbucketBuilds?.readState === 'unavailable' && !fresh)
  ) {
    return entry
  }
  const sameCommit =
    sameReview && Boolean(review.headSha?.trim()) && review.headSha === previous?.data?.headSha
  return {
    ...entry,
    data: {
      ...review,
      status: 'neutral',
      checksSummary: undefined,
      bitbucketBuilds: {
        values: sameCommit ? (previous?.data?.bitbucketBuilds?.values ?? []) : [],
        complete: false,
        readState: 'unavailable'
      }
    }
  }
}

export function isRetainedBitbucketReadinessUpdate(
  entry: Entry,
  started: Entry | undefined
): boolean {
  return Boolean(
    started &&
    entry.stale &&
    'bitbucketReadinessFailure' in entry &&
    entry.data?.provider === 'bitbucket' &&
    started.data?.provider === 'bitbucket' &&
    entry.fetchedAt === started.fetchedAt &&
    entry.providerReadGeneration === started.providerReadGeneration &&
    entry.data.headSha === started.data.headSha &&
    hostedReviewRefreshIdentity(entry.data) === hostedReviewRefreshIdentity(started.data)
  )
}
