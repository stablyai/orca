// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest'
import { createTestStore, seedStore } from '../../../../store/testing/app-store-test-fixture'
import { makeWorktree } from '../../../../store/slices/worktrees/worktree.test-fixture'
import { resolveCreatedHostedReviewLink } from './source-control-created-review-link'

// The fork has its own review 7 on another branch, and a push there could overwrite that work.
it('keeps pushing to the branch of a review created in the parent of a fork', async () => {
  const resolvePrBase = async () => ({ pushTarget: { remoteName: 'origin', branchName: 'other' } })
  const updateMeta = vi.fn(async (_saved: unknown) => ({}))
  const hostedReview = { forBranch: async () => null }
  vi.stubGlobal('api', { hostedReview, worktrees: { resolvePrBase, updateMeta } })
  const store = createTestStore()
  const worktree = makeWorktree({ id: 'repo1::/w', repoId: 'repo1', branch: 'refs/heads/fix' })
  seedStore(store, { worktreesByRepo: { repo1: [worktree] } })
  const review = { provider: 'github', number: 7, url: 'https://github.com/acme/w/pull/7' } as const
  const fork = { origin: 'me/w', remote: 'github', parent: 'acme/w' }
  const link = resolveCreatedHostedReviewLink(review, fork, 'fix')
  await store.getState().updateWorktreeMeta(worktree.id, link.worktree)
  const updates = { linkedPR: 7, pushTarget: { remoteName: 'github', branchName: 'fix' } }
  expect(updateMeta.mock.calls).toMatchObject([[{ updates }]])
})
