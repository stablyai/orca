import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  hostedReviewForBranchOutcome,
  type HostedReviewInfo
} from '#shared/source-control/hosted-review/hosted-review-contracts'
import type { HostedReviewCacheEntry } from '@/store/slices/hosted-review/hosted-review-cache-state'

const store = vi.hoisted<{
  prCache: Record<string, { data: unknown; fetchedAt: number }>
  hostedReviewCache: Record<string, HostedReviewCacheEntry<HostedReviewInfo>>
}>(() => ({ prCache: {}, hostedReviewCache: {} }))

vi.mock('@/store/index', () => ({ useAppStore: { getState: () => store } }))

import { watchPostWriteReadFreshness } from './post-write-read-freshness'

const review: HostedReviewInfo = {
  provider: 'gitlab',
  number: 7,
  title: 'MR',
  state: 'open',
  url: 'https://gitlab.example.com/g/p/-/merge_requests/7',
  status: 'success',
  updatedAt: '2026-01-01T00:00:00Z',
  mergeable: 'MERGEABLE'
}
const card = (
  extra: Partial<HostedReviewCacheEntry<HostedReviewInfo>>
): HostedReviewCacheEntry<HostedReviewInfo> => ({ data: review, fetchedAt: 10, ...extra })

beforeEach(() => {
  store.prCache = {}
  store.hostedReviewCache = {}
})

describe('watchPostWriteReadFreshness', () => {
  it('classifies provider, cached, and legacy bare replies', () => {
    expect([
      hostedReviewForBranchOutcome({ review, readOutcome: 'provider' }).readOutcome,
      hostedReviewForBranchOutcome({ review, readOutcome: 'cached' }).readOutcome,
      hostedReviewForBranchOutcome(review).readOutcome,
      hostedReviewForBranchOutcome(null).readOutcome
    ]).toEqual(['provider', 'cached', 'legacy', 'legacy'])
  })

  it('rejects cached/missing cards without prior generation and accepts fresh or newer legacy replies', () => {
    store.hostedReviewCache.c = card({ readGeneration: 1, readOutcome: 'cached' })
    const fresh = watchPostWriteReadFreshness('', 'c')
    store.hostedReviewCache.c = card({ fetchedAt: 20, readGeneration: 2, readOutcome: 'cached' })
    expect(fresh.card()).toBe(false)
    delete store.hostedReviewCache.c
    expect(fresh.card()).toBe(false)
    store.hostedReviewCache.c = card({
      providerReadGeneration: 3,
      readGeneration: 3,
      readOutcome: 'provider'
    })
    expect(fresh.card()).toBe(true)

    const legacy = watchPostWriteReadFreshness('', 'c')
    expect(legacy.card()).toBe(false)
    store.hostedReviewCache.c = card({
      providerReadGeneration: 3,
      readGeneration: 4,
      readOutcome: 'legacy'
    })
    expect(legacy.card()).toBe(true)
  })

  it('requires a published newer PR entry and rejects missing or removed entries', () => {
    const missing = watchPostWriteReadFreshness('pr', '')
    expect(missing.pr()).toBe(false)
    store.prCache.pr = { data: { number: 42 }, fetchedAt: 10 }
    expect(missing.pr()).toBe(true)
    const existing = watchPostWriteReadFreshness('pr', '')
    expect(existing.pr()).toBe(false)
    delete store.prCache.pr
    expect(existing.pr()).toBe(false)
    store.prCache.pr = { data: { number: 42 }, fetchedAt: 20 }
    expect(existing.pr()).toBe(true)
  })
})
