import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  configureWorkingTreeMergeDriver,
  createReviewFixtureRepo,
  squashMergedReviewOnNewerBase,
  type ReviewFixtureRepo
} from '../../../source-control/merged-review-head-equivalence.test-support'
import { mergedPRHeadMembership } from './merged-pr-head-membership'

// GitHub never saw the local commit; containment can only come from the local proof.
vi.mock('./merged-pr-commit-membership', () => ({
  getMergedPRHeadRelationship: vi.fn(async () => 'not-contained')
}))

let repo: ReviewFixtureRepo

beforeEach(async () => {
  repo = await createReviewFixtureRepo()
})

afterEach(async () => {
  await repo.remove()
})

function membership(head: string, reviewHead: string) {
  return mergedPRHeadMembership({
    ownerRepo: { owner: 'acme', repo: 'app' },
    prNumber: 7,
    prHeadOid: reviewHead,
    baseRefName: 'main',
    headOid: head,
    ghOptions: {},
    repoPath: repo.root,
    localGitOptions: {}
  })
}

// 'contained' becomes confirmedContainedHeadOid, which workspace cleanup reads as a landed head.
describe('mergedPRHeadMembership cleanup evidence', () => {
  it('confirms a local rebase of a review built on a newer base', async () => {
    const { head, reviewHead } = await squashMergedReviewOnNewerBase(repo, {
      'feature.txt': 'after\n'
    })

    await expect(membership(head, reviewHead)).resolves.toBe('contained')
  })

  it('withholds containment when only a merge driver reproduces the local tree', async () => {
    const { head, reviewHead } = await squashMergedReviewOnNewerBase(
      repo,
      { 'feature.txt': 'unpublished\n' },
      { 'feature.txt': 'main\n' }
    )
    await configureWorkingTreeMergeDriver(repo, 'unpublished\n')

    await expect(membership(head, reviewHead)).resolves.toBe('not-contained')
  })
})
