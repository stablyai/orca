import { expect, it } from 'vitest'
import {
  hasNewerHostedReviewCacheEntry,
  type HostedReviewCacheEntry
} from './hosted-review-cache-state'
import type { HostedReviewInfo } from '../../../../../shared/source-control/hosted-review/hosted-review-contracts'

it('keeps same-tick readiness invalidation separate from a newer provider answer', () => {
  const started: HostedReviewCacheEntry<HostedReviewInfo> = {
    data: {
      provider: 'bitbucket',
      number: 42,
      title: 'Seeded PR',
      url: 'https://bitbucket.org/example/repo/pull-requests/42',
      headSha: 'head',
      state: 'open',
      status: 'neutral',
      updatedAt: '',
      mergeable: 'UNKNOWN'
    },
    fetchedAt: 100,
    providerReadGeneration: 2
  }
  const invalidated = {
    ...started,
    stale: true,
    bitbucketReadinessFailure: {
      reviewNumber: 42,
      reviewUrl: 'https://bitbucket.org/example/repo/pull-requests/42',
      providerReadGeneration: 2
    }
  }
  expect(hasNewerHostedReviewCacheEntry({ key: invalidated }, 'key', 100, started)).toBe(false)
  expect(
    hasNewerHostedReviewCacheEntry(
      { key: { ...invalidated, providerReadGeneration: 3 } },
      'key',
      100,
      started
    )
  ).toBe(true)
  expect(
    hasNewerHostedReviewCacheEntry({ key: { ...invalidated, fetchedAt: 101 } }, 'key', 100, started)
  ).toBe(true)
})
