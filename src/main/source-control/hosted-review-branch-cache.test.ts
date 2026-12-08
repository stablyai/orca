import { describe, expect, it, vi } from 'vitest'
import type { HostedReviewInfo } from '../../shared/source-control/hosted-review/hosted-review-contracts'
import { readHostedReviewBranchCache } from './hosted-review-branch-cache'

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

it('propagates a failed creation lookup after a terminal GitCode review', async () => {
  const identity = {
    repoPath: '/repo/gitcode-closed',
    executionHostId: 'local' as const,
    branch: 'main'
  }
  await readHostedReviewBranchCache(identity, { headOid: 'abc' }, async () =>
    closedReview('gitcode')
  )
  await expect(
    readHostedReviewBranchCache(
      identity,
      { headOid: 'abc', force: true, requireFreshAbsence: true },
      async () => {
        throw new Error('refresh unavailable')
      }
    )
  ).rejects.toThrow('refresh unavailable')
})
