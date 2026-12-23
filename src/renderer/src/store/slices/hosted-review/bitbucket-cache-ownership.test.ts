import { expect, it } from 'vitest'
import {
  hasNewerHostedReviewCacheEntry,
  withHostedReviewCacheEntry,
  type HostedReviewCacheEntry
} from './hosted-review-cache-state'
import { requiresBitbucketBranchRead } from './bitbucket-cache-ownership'
import type { HostedReviewInfo } from '../../../../../shared/source-control/hosted-review/hosted-review-contracts'

const review: HostedReviewInfo = {
  provider: 'bitbucket',
  number: 42,
  title: 'Seeded PR',
  state: 'open',
  url: 'https://bitbucket.org/example/repo/pull-requests/42',
  headSha: 'head',
  status: 'success',
  updatedAt: '',
  mergeable: 'UNKNOWN',
  bitbucketBuilds: { complete: true, values: [] }
}
const started: HostedReviewCacheEntry<HostedReviewInfo> = {
  data: review,
  fetchedAt: 100,
  providerReadGeneration: 2
}

it('orders Bitbucket evidence independently from branch-selection authority', () => {
  const cached = { ...started, fetchedAt: 101, linkedReviewHintKey: '' }
  const guard = { hintKey: 'bitbucket:42', expectedReview: review }
  expect(hasNewerHostedReviewCacheEntry({ key: cached }, 'key', 100, started, guard)).toBe(false)
  expect(
    hasNewerHostedReviewCacheEntry(
      { key: { ...cached, providerReadGeneration: 3 } },
      'key',
      100,
      started,
      guard
    )
  ).toBe(true)
  const specific = { ...cached, linkedReviewHintKey: 'bitbucket:42', providerReadGeneration: 4 }
  expect(requiresBitbucketBranchRead(specific, '')).toBe(true)
  expect(requiresBitbucketBranchRead(specific, 'bitbucket:42')).toBe(false)
  for (const fetchedAt of [100, 101]) {
    expect(
      hasNewerHostedReviewCacheEntry({ key: { ...specific, fetchedAt } }, 'key', 100, started, {
        hintKey: ''
      })
    ).toBe(false)
    expect(
      hasNewerHostedReviewCacheEntry(
        { key: { ...specific, fetchedAt } },
        'key',
        100,
        started,
        guard
      )
    ).toBe(true)
  }
  const stale = {
    ...cached,
    data: { ...review, title: 'Stale metadata' },
    providerReadGeneration: 3
  }
  const selected = withHostedReviewCacheEntry({ key: specific }, 'key', stale).key
  expect(selected.data).toBe(specific.data)
  expect(selected.providerReadGeneration).toBe(4)
  expect(selected.linkedReviewHintKey).toBe('')
  const replacement = {
    ...stale,
    data: { ...review, number: 99, url: review.url.replace('/42', '/99') }
  }
  expect(withHostedReviewCacheEntry({ key: specific }, 'key', replacement).key.data).toBe(
    replacement.data
  )
  expect(hasNewerHostedReviewCacheEntry({ key: replacement }, 'key', 100, started, guard)).toBe(
    true
  )
})

it('requires usable commit and fresh build evidence to recover unavailable builds', () => {
  const unavailable = {
    ...started,
    data: {
      ...review,
      bitbucketBuilds: { complete: false, values: [], readState: 'unavailable' as const }
    }
  }
  for (const headSha of [undefined, '', ' ', 'changed']) {
    const incoming = {
      ...started,
      providerReadGeneration: 3,
      data: { ...review, headSha, bitbucketBuilds: undefined }
    }
    const data = withHostedReviewCacheEntry({ key: unavailable }, 'key', incoming).key.data
    expect(data?.status).toBe('neutral')
    expect(data?.bitbucketBuilds).toEqual({ complete: false, values: [], readState: 'unavailable' })
  }
  expect(
    withHostedReviewCacheEntry({ key: unavailable }, 'key', started).key.data?.bitbucketBuilds
      ?.readState
  ).toBe('unavailable')
  for (const complete of [true, false]) {
    const fresh = {
      ...started,
      providerReadGeneration: 3,
      data: { ...review, bitbucketBuilds: { complete, values: [] } }
    }
    expect(withHostedReviewCacheEntry({ key: unavailable }, 'key', fresh).key.data).toBe(fresh.data)
  }
})
