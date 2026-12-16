import { describe, expect, it, vi } from 'vitest'
import type { HostedReviewInfo } from '../../shared/source-control/hosted-review/hosted-review-contracts'
import { readHostedReviewBranchCache } from './hosted-review-branch-cache'
import { invalidateBitbucketHostedReviewCache } from './hosted-review-branch-cache-entries'

function closedReview(provider: HostedReviewInfo['provider']): HostedReviewInfo {
  return {
    provider,
    number: 9,
    title: 'Old',
    state: 'closed',
    url: 'https://example.test/9',
    status: 'neutral',
    updatedAt: '2026-05-22',
    mergeable: 'UNKNOWN',
    headSha: 'a'.repeat(40)
  }
}

async function lookupsAcrossHeadMove(
  provider: HostedReviewInfo['provider'],
  repoPath: string
): Promise<number> {
  const lookup = vi.fn(async () => closedReview(provider))
  const identity = { repoPath, executionHostId: 'local' as const, branch: 'cross/main' }
  await readHostedReviewBranchCache(identity, { headOid: 'a'.repeat(40) }, lookup)
  await readHostedReviewBranchCache(identity, { headOid: 'a'.repeat(40) }, lookup)
  await readHostedReviewBranchCache(identity, { headOid: 'b'.repeat(40) }, lookup)
  return lookup.mock.calls.length
}

describe('hosted review branch cache head sensitivity', () => {
  it('re-reads a GitLab closed MR once the worktree head moves', async () => {
    await expect(lookupsAcrossHeadMove('gitlab', '/repo/gitlab-closed')).resolves.toBe(2)
  })

  it('keeps serving a closed review whose visibility does not depend on head', async () => {
    await expect(lookupsAcrossHeadMove('github', '/repo/github-closed')).resolves.toBe(1)
  })
})

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

it('preserves active Bitbucket demand joining discovery, sharing one bounded enrichment', async () => {
  for (const state of ['open', 'draft'] as const) {
    for (const enriched of [false, true]) {
      const identity = {
        repoPath: `/seeded/active-demand-${state}-${enriched}`,
        executionHostId: 'local' as const,
        branch: 'feature'
      }
      const discovery = deferred<HostedReviewInfo>()
      const metadata = { ...closedReview('bitbucket'), state }
      const ready = enriched
        ? {
            ...metadata,
            bitbucketMergeability: { state: 'clear' as const, complete: true, checks: [] }
          }
        : metadata
      let reads = 0
      const background = readHostedReviewBranchCache(
        identity,
        { headOid: null },
        () => discovery.promise
      )
      const activeRead = () =>
        readHostedReviewBranchCache(identity, { headOid: null, active: true }, async () => {
          reads++
          return ready
        })
      const selected = activeRead()
      const shared = activeRead()
      discovery.resolve(metadata)
      expect((await background).review?.bitbucketMergeability).toBeUndefined()
      expect((await selected).review).toEqual(ready)
      expect((await shared).review).toEqual(ready)
      expect(reads).toBe(1)
      expect(
        (
          await readHostedReviewBranchCache(identity, { headOid: null }, async () => {
            throw new Error('Unexpected background read')
          })
        ).review
      ).toEqual(ready)
    }
  }
})

it('connection invalidation fences retired and undiscovered Bitbucket reads without invalidating other providers', async () => {
  for (const stored of [false, true]) {
    const identity = {
      repoPath: `/seeded/connection-${stored}`,
      executionHostId: 'local' as const,
      branch: 'feature'
    }
    const old = {
      ...closedReview('bitbucket'),
      title: 'Previous account',
      state: 'open' as const,
      bitbucketMergeability: { state: 'clear' as const, complete: true, checks: [] }
    }
    if (stored) {
      await readHostedReviewBranchCache(identity, { headOid: null }, async () => old)
    }
    const pending = deferred<HostedReviewInfo>()
    const previous = readHostedReviewBranchCache(
      identity,
      { headOid: null, force: true },
      () => pending.promise
    )
    const githubIdentity = { ...identity, repoPath: `${identity.repoPath}-github` }
    const githubPending = deferred<HostedReviewInfo>()
    const github = readHostedReviewBranchCache(
      githubIdentity,
      { headOid: null },
      () => githubPending.promise
    )
    invalidateBitbucketHostedReviewCache()
    const next = {
      ...old,
      title: 'New account',
      bitbucketMergeability: { state: 'unknown' as const, complete: false, checks: [] }
    }
    expect(
      (
        await readHostedReviewBranchCache(
          identity,
          { headOid: null, userRefresh: true },
          async () => next
        )
      ).review
    ).toEqual(next)
    pending.resolve(old)
    expect((await previous).review).toEqual(next)
    expect(
      (
        await readHostedReviewBranchCache(identity, { headOid: null }, async () => {
          throw new Error('Old response overwrote new account')
        })
      ).review
    ).toEqual(next)
    githubPending.resolve(closedReview('github'))
    expect((await github).readOutcome).toBe('provider')
    expect(
      (
        await readHostedReviewBranchCache(githubIdentity, { headOid: null }, async () => {
          throw new Error('Unexpected GitHub read')
        })
      ).review?.provider
    ).toBe('github')
  }
})
