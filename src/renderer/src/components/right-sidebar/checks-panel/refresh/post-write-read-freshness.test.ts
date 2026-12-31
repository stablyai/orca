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

import { watchPostWriteCardFreshness, watchPostWritePrFreshness } from './post-write-read-freshness'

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
const setCard = (extra: Partial<HostedReviewCacheEntry<HostedReviewInfo>>) => {
  store.hostedReviewCache.c = { data: review, fetchedAt: 10, ...extra }
}
const setPr = (fetchedAt: number) => {
  store.prCache.pr = { data: { number: 42 }, fetchedAt }
}

beforeEach(() => {
  store.prCache = {}
  store.hostedReviewCache = {}
})

describe('post-write read freshness', () => {
  it('classifies provider, cached, and legacy bare replies', () => {
    expect([
      hostedReviewForBranchOutcome({ review, readOutcome: 'provider' }).readOutcome,
      hostedReviewForBranchOutcome({ review, readOutcome: 'cached' }).readOutcome,
      hostedReviewForBranchOutcome(review).readOutcome,
      hostedReviewForBranchOutcome(null).readOutcome
    ]).toEqual(['provider', 'cached', 'legacy', 'legacy'])
  })

  it('rejects cached/missing cards without prior generation and accepts fresh or newer legacy replies', () => {
    setCard({ readGeneration: 1, readOutcome: 'cached' })
    const isCardFresh = watchPostWriteCardFreshness('c')
    setCard({ fetchedAt: 20, readGeneration: 2, readOutcome: 'cached' })
    expect(isCardFresh()).toBe(false)
    delete store.hostedReviewCache.c
    expect(isCardFresh()).toBe(false)
    setCard({ providerReadGeneration: 3, readGeneration: 3, readOutcome: 'provider' })
    expect(isCardFresh()).toBe(true)

    const isLegacyFresh = watchPostWriteCardFreshness('c')
    expect(isLegacyFresh()).toBe(false)
    setCard({ providerReadGeneration: 3, readGeneration: 4, readOutcome: 'legacy' })
    expect(isLegacyFresh()).toBe(true)
  })

  it('requires a published newer PR entry and rejects missing or removed entries', () => {
    const missing = watchPostWritePrFreshness('pr')
    expect(missing()).toBe(false)
    setPr(10)
    expect(missing()).toBe(true)
    const existing = watchPostWritePrFreshness('pr')
    expect(existing()).toBe(false)
    delete store.prCache.pr
    expect(existing()).toBe(false)
    setPr(20)
    expect(existing()).toBe(true)
  })

  it('rejects pre-write provider completions during PR read and cached forced card replies carrying them', () => {
    setPr(10)
    setCard({ readGeneration: 1, readOutcome: 'cached' })
    const isPrFresh = watchPostWritePrFreshness('pr')
    const earlyCardWatch = watchPostWriteCardFreshness('c')
    setCard({
      fetchedAt: 15,
      providerReadGeneration: 2,
      readGeneration: 2,
      readOutcome: 'provider'
    })
    setPr(20)
    const isCardFresh = watchPostWriteCardFreshness('c')
    expect(isPrFresh() && isCardFresh()).toBe(false)
    setCard({ fetchedAt: 25, providerReadGeneration: 2, readGeneration: 3, readOutcome: 'cached' })
    expect([isPrFresh() && isCardFresh(), earlyCardWatch()]).toEqual([false, false])
    setCard({
      fetchedAt: 25,
      providerReadGeneration: 3,
      readGeneration: 3,
      readOutcome: 'provider'
    })
    expect(isPrFresh() && isCardFresh()).toBe(true)
  })
})
