import { expect, it } from 'vitest'
import type { Worktree } from '../../../../../shared/worktree/types'
import type { Repo } from '../../../../../shared/repository/repo-types'
import { captureBitbucketLinkRead } from './bitbucket-link-read'
import {
  bumpHostedReviewLinkMutationGeneration,
  pruneHostedReviewLinkMutationGenerations,
  migrateHostedReviewLinkMutationGeneration,
  getHostedReviewLinkMutationGeneration
} from '../worktrees/metadata/hosted-review-link-mutation'

it('fences pre-link responses by worktree copy without invalidating independent discovery', () => {
  const repo: Repo = {
    id: 'link-fence',
    path: '/seeded/repo',
    displayName: 'Seeded',
    badgeColor: '',
    addedAt: 1
  }
  const row: Worktree = {
    id: 'link-fence::/seeded/wt',
    repoId: repo.id,
    branch: 'feature',
    linkedBitbucketPR: 42,
    path: '/seeded/wt',
    head: 'seeded-head',
    displayName: 'Seeded',
    comment: '',
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 0,
    isBare: false,
    isMainWorktree: false
  }
  const state = { worktreesByRepo: { [repo.id]: [row] }, detectedWorktreesByRepo: {} }
  const twin = { ...row, hostId: 'ssh:other' as const }
  pruneHostedReviewLinkMutationGenerations([row.id, 'renamed'])
  const old = captureBitbucketLinkRead(state, repo, 'feature')
  bumpHostedReviewLinkMutationGeneration(row.id, twin)
  expect(old(state)).toBe(true)
  bumpHostedReviewLinkMutationGeneration(row.id, row)
  expect(old(state)).toBe(false)
  const discovery = captureBitbucketLinkRead(state, repo, 'feature')
  expect(discovery(state)).toBe(true)
  expect(discovery({ ...state, worktreesByRepo: {} })).toBe(false)
  expect(
    discovery({ ...state, worktreesByRepo: { [repo.id]: [{ ...row, branch: 'other' }] } })
  ).toBe(false)
  const generation = getHostedReviewLinkMutationGeneration(row.id, row)
  migrateHostedReviewLinkMutationGeneration(row.id, 'renamed')
  expect(getHostedReviewLinkMutationGeneration('renamed', row)).toBe(generation)
  pruneHostedReviewLinkMutationGenerations(['renamed'])
  expect(getHostedReviewLinkMutationGeneration('renamed', row)).toBe(0)
})
