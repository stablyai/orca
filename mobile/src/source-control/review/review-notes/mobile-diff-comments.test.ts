import { expect, it } from 'vitest'
import { DiffCommentSchema } from '../../../../../src/shared/file-review/diff-comment-schema'
import { buildMobileDiffReviewQueue } from '../diff-state/mobile-diff-review-queue'
import { addMobileDiffComment, normalizeMobileDiffComments } from './mobile-diff-comments'
import { mobileDiffReviewNotesForItem } from './mobile-diff-review-notes-for-item'

it('keeps an unstaged note tied to its diff content after a host round trip', () => {
  const item = buildMobileDiffReviewQueue({
    worktreeId: 'w',
    statusEntries: [
      { path: 'settings.ts', area: 'unstaged', status: 'modified', added: 1, removed: 1 }
    ],
    branchEntries: [],
    comments: [],
    reviewState: { version: 1, files: {} }
  })[0]!
  const { comment } = addMobileDiffComment([], {
    id: 'note',
    worktreeId: 'w',
    filePath: item.filePath,
    scope: 'unstaged',
    lineNumber: 1,
    body: 'Why raise the limit?',
    createdAt: 1,
    diffIdentity: item.diffIdentity,
    unstagedDiffContentId: 'reviewed'
  })
  const restored = normalizeMobileDiffComments([DiffCommentSchema.parse(comment)], 'w')

  const staleIdsFor = (contentId: string) => [
    ...mobileDiffReviewNotesForItem(restored, item, () => contentId).staleCommentIds
  ]

  expect(staleIdsFor('reviewed')).toEqual([])
  expect(staleIdsFor('changed')).toEqual(['note'])
})
