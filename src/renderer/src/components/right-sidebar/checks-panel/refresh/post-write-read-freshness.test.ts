import { beforeEach, describe, expect, it, vi } from 'vitest'
import { getGitHubPRCacheKey } from '#shared/github/cache/github-cache-key'
import {
  hostedReviewForBranchOutcome,
  type HostedReviewInfo
} from '#shared/source-control/hosted-review/hosted-review-contracts'
import { hostedReviewInfoFromGitHubPRInfo } from '#shared/source-control/hosted-review/hosted-review-github'
import { syncHostedReviewCacheFromGitHubPRResult } from '@/store/github/pull-requests/pr-result-routing'
import type { HostedReviewCacheEntry } from '@/store/slices/hosted-review/hosted-review-cache-state'
import { getHostedReviewCacheKey } from '@/store/slices/hosted-review/hosted-review-cache-identity'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { createParentPrChecksProjectionSelector } from '../../hosted-review/folder-checks/parent-pr-checks-projection-selector'
import { getParentPrChecksRefreshIdentity } from '../../hosted-review/folder-checks/parent-pr-checks-rows'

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

function folderChecksFor(found: HostedReviewInfo) {
  const repo = { id: 'app', path: '/app', displayName: 'App', badgeColor: '', addedAt: 0 }
  const branch = 'feature'
  const worktree = makeWorktree({ id: 'wt', repoId: repo.id, branch })
  const identity = getParentPrChecksRefreshIdentity(worktree, repo, branch)
  const select = createParentPrChecksProjectionSelector({
    repos: [repo],
    worktrees: [worktree],
    settings: null,
    refreshOutcomes: new Map([[identity, { kind: 'found', review: found }]])
  })
  const key = getHostedReviewCacheKey(repo.path, branch, null, repo.id)
  const state = { prCache: {}, checksCache: {}, hostedReviewCache: {} }
  return { repo, branch, key, select, state }
}

it('updates folder PR checks when revalidation supersedes a passing refresh outcome', () => {
  const { branch, key, select, state } = folderChecksFor(review)
  const otherKey = getHostedReviewCacheKey('/other', branch, null, 'other')
  const passing = { data: review, fetchedAt: 10, linkedReviewHintKey: '' }
  const failing = { ...passing, data: { ...review, status: 'failure' as const }, fetchedAt: 20 }

  expect(select(state).summary).toMatchObject({ passing: 1, failing: 0 })
  const initial = select({ ...state, hostedReviewCache: { [key]: passing } })
  expect(initial.summary).toMatchObject({ passing: 1, failing: 0 })
  const updated = select({ ...state, hostedReviewCache: { [key]: failing } })
  expect(updated.summary).toMatchObject({ passing: 0, failing: 1 })
  const unrelated = { [key]: failing, [otherKey]: passing }
  expect(select({ ...state, hostedReviewCache: unrelated })).toBe(updated)
})

it('updates unlinked folder PR checks from a GitHub branch refresh with a linked-style hint', () => {
  const pr = {
    number: 42,
    title: 'PR',
    state: 'open',
    url: 'https://github.com/org/app/pull/42',
    checksStatus: 'success',
    updatedAt: review.updatedAt,
    mergeable: 'MERGEABLE'
  } as const
  const { repo, branch, key, select, state } = folderChecksFor(hostedReviewInfoFromGitHubPRInfo(pr))
  const lookup = { repoPath: repo.path, repoId: repo.id, branch, settings: null }
  const { cache } = syncHostedReviewCacheFromGitHubPRResult({
    ...lookup,
    cache: {},
    pr,
    fetchedAt: 10
  })
  expect(select({ ...state, hostedReviewCache: cache }).rows[0].reviewStatus).toBe('success')
  const { cache: refreshed } = syncHostedReviewCacheFromGitHubPRResult({
    ...lookup,
    cache,
    pr: { ...pr, checksStatus: 'failure' },
    fetchedAt: 20
  })
  const unproven = { ...refreshed[key], branchLookupGitHubPRNumber: 43 }
  expect(select({ ...state, hostedReviewCache: { [key]: unproven } }).summary.passing).toBe(1)
  const updated = select({ ...state, hostedReviewCache: refreshed })
  expect(updated.rows[0].reviewStatus).toBe('failure')
  expect(updated.summary).toMatchObject({ passing: 0, failing: 1 })

  const { cache: missed } = syncHostedReviewCacheFromGitHubPRResult({
    ...lookup,
    cache: refreshed,
    pr: null,
    fetchedAt: 30
  })
  const prKey = getGitHubPRCacheKey(repo.path, repo.id, branch, null)
  const afterMiss = (fetchedAt: number) =>
    select({ ...state, hostedReviewCache: missed, prCache: { [prKey]: { data: pr, fetchedAt } } })
  expect(afterMiss(10).summary.knownReview).toBe(0)
  expect(afterMiss(40).summary.passing).toBe(1)
})

it('clears a found folder review only after an authoritative branch miss', () => {
  const { key, select, state } = folderChecksFor(review)
  const project = (entry: HostedReviewCacheEntry<HostedReviewInfo>) =>
    select({ ...state, hostedReviewCache: { [key]: entry } })
  expect(project({ data: review, fetchedAt: 10, linkedReviewHintKey: '' }).summary.passing).toBe(1)
  const miss = { data: null, fetchedAt: 20, linkedReviewHintKey: '' }
  expect(project({ ...miss, readOutcome: 'cached' }).summary.passing).toBe(1)
  expect(project({ ...miss, stale: true }).summary.passing).toBe(1)
  expect(project({ ...miss, linkedReviewHintKey: 'github:42' }).summary.passing).toBe(1)

  expect(select(state).rows[0]).toMatchObject({ reviewNumber: 7, status: 'success' })
  const providerMiss = {
    ...miss,
    providerReadGeneration: 2,
    readGeneration: 2,
    readOutcome: 'provider'
  } as const
  const cleared = project(providerMiss)
  expect(cleared.rows[0]).toMatchObject({
    status: 'noReview',
    reviewNumber: null,
    reviewStatus: null
  })
  expect(cleared.summary).toMatchObject({ passing: 0, knownReview: 0, noPr: 1 })
  const cached = project({
    ...providerMiss,
    fetchedAt: 30,
    readGeneration: 3,
    readOutcome: 'cached'
  })
  expect(cached.rows[0]).toMatchObject({
    status: 'noReview',
    reviewNumber: null,
    reviewStatus: null
  })
  expect(cached.summary).toMatchObject({ passing: 0, knownReview: 0, noPr: 1 })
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
