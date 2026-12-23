import type { AppState } from '../../types'
import type { HostedReviewInfo } from '../../../../../shared/source-control/hosted-review/hosted-review-contracts'
import type { LinkedReviewHints } from './hosted-review-cache-identity'
import {
  withHostedReviewCacheEntry,
  type HostedReviewCacheEntry,
  type HostedReviewFetchOptions
} from './hosted-review-cache-state'
import {
  invalidateFailedBitbucketReadiness,
  retainFailedBitbucketReadiness,
  needsBitbucketReadiness
} from './bitbucket-readiness-failure'

type Entry = HostedReviewCacheEntry<HostedReviewInfo>
type ReadOptions = HostedReviewFetchOptions & LinkedReviewHints

export function createHostedReviewReadEntry(
  review: HostedReviewInfo | null,
  {
    generation,
    readOutcome,
    hintKey,
    options
  }: {
    generation: number
    readOutcome: 'provider' | 'cached'
    hintKey: string
    options?: ReadOptions
  },
  currentEntry: Entry | undefined
): Entry {
  return retainFailedBitbucketReadiness(
    {
      data: review,
      fetchedAt: Date.now(),
      linkedReviewHintKey: hintKey,
      // Cache hits, fallbacks and older hosts' bare replies keep the newest one already seen.
      providerReadGeneration:
        readOutcome === 'provider' ? generation : currentEntry?.providerReadGeneration,
      // Why: fallback PR hints come from this branch's PR cache; preserve that provenance separately from request identity.
      ...(review?.provider === 'github' &&
      options?.linkedGitHubPR == null &&
      options?.linkedGitLabMR == null &&
      options?.linkedBitbucketPR == null &&
      options?.linkedAzureDevOpsPR == null &&
      options?.linkedGiteaPR == null
        ? { branchLookupGitHubPRNumber: review.number }
        : {})
    },
    currentEntry
  )
}

export function failedBitbucketReadinessState(
  state: Pick<AppState, 'hostedReviewCache'>,
  cacheKey: string,
  started: Entry | undefined
): Pick<AppState, 'hostedReviewCache'> {
  const entry = invalidateFailedBitbucketReadiness(state.hostedReviewCache[cacheKey], started)
  return entry
    ? { hostedReviewCache: withHostedReviewCacheEntry(state.hostedReviewCache, cacheKey, entry) }
    : state
}

export function enrichJoinedBitbucketRead(
  flight: { promise: Promise<HostedReviewInfo | null>; active: boolean },
  options: ReadOptions | undefined,
  retry: () => Promise<HostedReviewInfo | null>
): Promise<HostedReviewInfo | null> {
  return flight.promise.then((review) =>
    options?.active && !flight.active && needsBitbucketReadiness(review) ? retry() : review
  )
}

export function staleHostedReviewReferenceState(
  state: Pick<AppState, 'hostedReviewCache'>,
  cacheKey: string,
  cached: Entry
): Pick<AppState, 'hostedReviewCache'> {
  return {
    hostedReviewCache: {
      ...state.hostedReviewCache,
      [cacheKey]: { ...cached, stale: true }
    }
  }
}
