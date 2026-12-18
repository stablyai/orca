import { expect, it } from 'vitest'
import { gitStatusHostPayloadSchema } from '../../git/git-status-reply-schema'
import { addMobileDiffComment } from '../review-notes/mobile-diff-comments'
import { buildMobileDiffReviewQueue } from './mobile-diff-review-queue'
import { reviewDescriptorFromItem } from './mobile-diff-review-screen-model'
import { markMobileDiffReviewFileReviewed } from './mobile-diff-review-state'

it('invalidates Viewed and notes when indexOid changes with identical line counts', () => {
  const emptyReview = { version: 1 as const, files: {} }
  const firstItem = (
    rawEntry: Record<string, unknown>,
    reviewState = emptyReview,
    comments: ReturnType<typeof addMobileDiffComment>['comments'] = []
  ) => {
    const { entries } = gitStatusHostPayloadSchema.parse({ entries: [rawEntry] })
    return buildMobileDiffReviewQueue({
      worktreeId: 'w',
      statusEntries: entries,
      branchEntries: [],
      comments,
      reviewState
    })[0]!
  }

  const staged = { path: 'a.ts', status: 'modified', area: 'staged', added: 1, removed: 1 }
  const initialStaged = firstItem({ ...staged, indexOid: '1111111' })
  const viewed = markMobileDiffReviewFileReviewed(
    emptyReview,
    reviewDescriptorFromItem(initialStaged)!,
    1
  )
  const stagedNotes = addMobileDiffComment([], {
    id: 'n1',
    worktreeId: 'w',
    filePath: 'a.ts',
    lineNumber: 1,
    body: 'check limit',
    createdAt: 1,
    scope: 'staged',
    diffIdentity: initialStaged.diffIdentity
  }).comments

  const sameStaged = firstItem({ ...staged, indexOid: '1111111' }, viewed, stagedNotes)
  expect(sameStaged.isReviewed).toBe(true)
  expect(sameStaged.staleNoteCount).toBe(0)

  const restaged = firstItem({ ...staged, indexOid: '2222222' }, viewed, stagedNotes)
  expect(restaged.isReviewed).toBe(false)
  expect(restaged.changedSinceReview).toBe(true)
  expect(restaged.staleNoteCount).toBe(1)

  // Unstaged diffs compare index against worktree, so an index rewrite also stales unstaged notes.
  const unstaged = { path: 'u.ts', status: 'modified', area: 'unstaged', added: 1, removed: 1 }
  const initialUnstaged = firstItem({ ...unstaged, indexOid: 'aaaaaaa' })
  const unstagedNotes = addMobileDiffComment([], {
    id: 'n2',
    worktreeId: 'w',
    filePath: 'u.ts',
    lineNumber: 1,
    body: 'check unstaged',
    createdAt: 1,
    scope: 'unstaged',
    diffIdentity: initialUnstaged.diffIdentity
  }).comments
  expect(
    firstItem({ ...unstaged, indexOid: 'bbbbbbb' }, emptyReview, unstagedNotes).staleNoteCount
  ).toBe(1)

  // Pin the pre-indexOid hash so absent or salvaged indexOid never shifts older hosts' review state.
  expect(firstItem(staged).diffIdentity).toBe('dr85zdu')
  expect(firstItem({ ...staged, indexOid: 123 }).diffIdentity).toBe('dr85zdu')
})
