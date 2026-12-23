import type { HostedReviewInfo } from '../../../../../shared/source-control/hosted-review/hosted-review-contracts'
import type { HostedReviewCacheEntry } from './hosted-review-cache-state'

type Entry = HostedReviewCacheEntry<HostedReviewInfo>
type Failure = NonNullable<Entry['bitbucketReadinessFailure']>

function matches(review: HostedReviewInfo | null | undefined, failure: Failure): boolean {
  return (
    review?.provider === 'bitbucket' &&
    review.number === failure.reviewNumber &&
    review.url === failure.reviewUrl
  )
}

function withoutReadiness(review: HostedReviewInfo): HostedReviewInfo {
  return {
    ...review,
    mergeable: 'UNKNOWN',
    bitbucketMergeability: { state: 'unknown', complete: false, checks: [] }
  }
}

export function invalidateFailedBitbucketReadiness(
  entry: Entry | undefined,
  started: Entry | undefined
): Entry | undefined {
  if (started?.data?.provider !== 'bitbucket' || entry?.data?.provider !== 'bitbucket') {
    return undefined
  }
  const failure: Failure = {
    reviewNumber: started.data.number,
    reviewUrl: started.data.url,
    providerReadGeneration: started.providerReadGeneration ?? 0
  }
  if (
    !matches(entry.data, failure) ||
    (entry.providerReadGeneration ?? 0) > failure.providerReadGeneration
  ) {
    return undefined
  }
  return {
    ...entry,
    stale: true,
    bitbucketReadinessFailure: entry.bitbucketReadinessFailure ?? failure,
    data: withoutReadiness(entry.data)
  }
}

export function retainFailedBitbucketReadiness(entry: Entry, previous: Entry | undefined): Entry {
  const failure = previous?.bitbucketReadinessFailure
  if (
    !failure ||
    (entry.providerReadGeneration ?? 0) > failure.providerReadGeneration ||
    (entry.data !== null && !matches(entry.data, failure))
  ) {
    return entry
  }
  return {
    ...entry,
    stale: true,
    bitbucketReadinessFailure: failure,
    data: entry.data ? withoutReadiness(entry.data) : null
  }
}

export function needsBitbucketReadiness(review: HostedReviewInfo | null | undefined): boolean {
  return (
    review?.provider === 'bitbucket' &&
    (review.state === 'open' || review.state === 'draft') &&
    !review.bitbucketMergeability
  )
}
