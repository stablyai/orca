import { expect, test } from 'vitest'
import type { HostedReviewInfo } from '../../../../../shared/source-control/hosted-review/hosted-review-contracts'
import type { HostedReviewCacheEntry } from './hosted-review-cache-state'
import {
  invalidateFailedBitbucketReadiness,
  retainFailedBitbucketReadiness
} from './bitbucket-readiness-failure'

const review: HostedReviewInfo = {
  provider: 'bitbucket',
  number: 42,
  url: 'https://bitbucket.org/team/repo/pull-requests/42',
  title: 'Change',
  state: 'open',
  status: 'success',
  mergeable: 'MERGEABLE',
  updatedAt: '',
  bitbucketMergeability: { state: 'clear', complete: true, checks: [] }
}

test('only newer provider evidence clears failure for the same review', () => {
  const original: HostedReviewCacheEntry<HostedReviewInfo> = {
    data: review,
    fetchedAt: 100,
    providerReadGeneration: 7
  }
  let failed = invalidateFailedBitbucketReadiness(original, original)!
  expect(failed.data?.bitbucketMergeability?.state).toBe('unknown')
  for (const generation of [7, undefined, 7]) {
    const fallback = retainFailedBitbucketReadiness(
      {
        data: { ...review, title: 'Updated metadata' },
        fetchedAt: 200,
        providerReadGeneration: generation
      },
      failed
    )
    expect(fallback.data?.mergeable).toBe('UNKNOWN')
    expect(fallback.data?.title).toBe('Updated metadata')
    expect(fallback.bitbucketReadinessFailure?.providerReadGeneration).toBe(7)
    failed = fallback
  }
  const absent = retainFailedBitbucketReadiness({ data: null, fetchedAt: 300 }, failed)
  expect(
    retainFailedBitbucketReadiness({ ...original, fetchedAt: 400 }, absent).data?.mergeable
  ).toBe('UNKNOWN')
  const provider = retainFailedBitbucketReadiness(
    { ...original, fetchedAt: 500, providerReadGeneration: 8 },
    failed
  )
  expect(provider.data).toBe(review)
  expect(provider.bitbucketReadinessFailure).toBeUndefined()
  expect(invalidateFailedBitbucketReadiness(provider, original)).toBeUndefined()
  const renamed = {
    ...original,
    data: { ...review, number: 43, url: 'https://bitbucket.org/team/repo/pull-requests/43' }
  }
  expect(retainFailedBitbucketReadiness(renamed, failed)).toBe(renamed)
  expect(invalidateFailedBitbucketReadiness(renamed, original)).toBeUndefined()
  const cachedDuringFailure = { ...original, data: { ...review }, fetchedAt: 600 }
  expect(invalidateFailedBitbucketReadiness(cachedDuringFailure, original)?.data?.mergeable).toBe(
    'UNKNOWN'
  )
  const github = { ...original, data: { ...review, provider: 'github' as const } }
  expect(invalidateFailedBitbucketReadiness(github, github)).toBeUndefined()
  expect(retainFailedBitbucketReadiness(github, failed)).toBe(github)
})
