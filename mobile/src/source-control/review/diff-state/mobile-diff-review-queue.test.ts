import { expect, it } from 'vitest'
import { gitStatusHostPayloadSchema } from '../../git/git-status-reply-schema'
import { buildMobileDiffReviewQueue } from './mobile-diff-review-queue'
import { reviewDescriptorFromItem } from './mobile-diff-review-screen-model'
import { markMobileDiffReviewFileReviewed } from './mobile-diff-review-state'

it('clears Viewed when a staged file is restaged with the same line counts', () => {
  const notViewed = { version: 1 as const, files: {} }
  const stagedFile = (indexOid: string, reviewState = notViewed) => {
    const { entries } = gitStatusHostPayloadSchema.parse({
      entries: [
        { path: 'a.ts', status: 'modified', area: 'staged', indexOid, added: 1, removed: 1 }
      ]
    })
    return buildMobileDiffReviewQueue({
      worktreeId: 'w',
      statusEntries: entries,
      branchEntries: [],
      comments: [],
      reviewState
    })[0]!
  }
  const viewed = markMobileDiffReviewFileReviewed(
    notViewed,
    reviewDescriptorFromItem(stagedFile('1111111'))!,
    1
  )

  expect(stagedFile('1111111', viewed).isReviewed).toBe(true)
  expect(stagedFile('2222222', viewed).isReviewed).toBe(false)
})
