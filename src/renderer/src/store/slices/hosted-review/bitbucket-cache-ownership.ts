import type { HostedReviewInfo } from '../../../../../shared/source-control/hosted-review/hosted-review-contracts'
import type { HostedReviewCacheEntry } from './hosted-review-cache-state'
import {
  hostedReviewRefreshIdentity,
  type HostedReviewRefreshIdentity
} from './hosted-review-refresh-guard'

type Entry = HostedReviewCacheEntry<HostedReviewInfo>
export type BitbucketReadScope = { hintKey: string; expectedReview?: HostedReviewRefreshIdentity }

function sameReview(
  a: HostedReviewInfo | null | undefined,
  b: HostedReviewRefreshIdentity | null | undefined
): boolean {
  return (
    a?.provider === 'bitbucket' &&
    b?.provider === 'bitbucket' &&
    hostedReviewRefreshIdentity(a) === hostedReviewRefreshIdentity(b)
  )
}

function specific(entry: Entry | undefined): boolean {
  return (
    entry?.data?.provider === 'bitbucket' &&
    (entry.linkedReviewHintKey ?? '').split('|').some((hint) => hint.startsWith('bitbucket:'))
  )
}

export function requiresBitbucketBranchRead(entry: Entry | undefined, hintKey: string): boolean {
  return hintKey === '' && specific(entry)
}

export function doesNotSupersedeBitbucketRead(
  entry: Entry,
  started: Entry | undefined,
  scope: BitbucketReadScope | undefined
): boolean {
  if (!scope) {
    return false
  }
  if (!scope.expectedReview && scope.hintKey === '' && specific(entry)) {
    return true
  }
  return Boolean(
    scope.expectedReview?.provider === 'bitbucket' &&
    sameReview(entry.data, scope.expectedReview) &&
    sameReview(started?.data, scope.expectedReview) &&
    entry.providerReadGeneration === started?.providerReadGeneration &&
    entry.data?.headSha?.trim() &&
    entry.data.headSha === started?.data?.headSha
  )
}

export function retainNewerBitbucketSpecificData(entry: Entry, previous: Entry | undefined): Entry {
  if (
    entry.linkedReviewHintKey !== '' ||
    !specific(previous) ||
    !sameReview(entry.data, previous?.data) ||
    !entry.data?.headSha?.trim() ||
    entry.data.headSha !== previous?.data?.headSha ||
    (entry.providerReadGeneration ?? 0) > (previous?.providerReadGeneration ?? 0)
  ) {
    return entry
  }
  return {
    ...entry,
    data: previous?.data ?? null,
    providerReadGeneration: previous?.providerReadGeneration
  }
}
