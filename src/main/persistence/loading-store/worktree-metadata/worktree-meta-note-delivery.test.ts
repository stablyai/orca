import { expect, it } from 'vitest'
import type { DiffComment } from '../../../../shared/file-review/diff-comment-types'
import { mergeWorktreeMetaForWrite } from './worktree-meta-write-normalization'

it('keeps a newer same-ID edit when an older delivery receipt reaches the workspace host', () => {
  const draft: DiffComment = {
    id: 'draft',
    worktreeId: 'project::workspace',
    filePath: 'plan.md',
    lineNumber: 3,
    body: 'Draft',
    createdAt: 1,
    side: 'modified'
  }
  const matching = { ...draft, id: 'delivered', body: 'Delivered as written' }
  const edited = { ...draft, body: 'Edited after handoff' }
  const independent = { ...draft, id: 'new', body: 'Added on another device' }
  const before = mergeWorktreeMetaForWrite(undefined, { diffComments: [draft, matching] })
  const current = mergeWorktreeMetaForWrite(before, {
    diffCommentsBase: [draft, matching],
    diffComments: [edited, matching, independent]
  })

  const cleaned = mergeWorktreeMetaForWrite(current, {
    deliveredDiffCommentSnapshots: [draft, matching]
  })

  expect(cleaned.diffComments?.map((note) => note.body)).toEqual([
    'Edited after handoff',
    'Added on another device'
  ])
  expect(cleaned).not.toHaveProperty('deliveredDiffCommentSnapshots')

  const explicitClear = mergeWorktreeMetaForWrite(cleaned, {
    diffCommentsBase: [draft],
    diffComments: []
  })
  expect(explicitClear.diffComments?.map((note) => note.body)).toEqual(['Added on another device'])
})

it('retires only the review note with the delivered commit and parent', () => {
  const draft: DiffComment = {
    id: 'anchored',
    worktreeId: 'project::workspace',
    filePath: 'sample.ts',
    lineNumber: 3,
    body: 'Review note',
    createdAt: 1,
    side: 'modified',
    reviewedCommit: { commitOid: 'a'.repeat(40), parentOid: 'b'.repeat(40) }
  }
  const { reviewedCommit: _anchor, ...unanchored } = draft
  const wrongParent = { ...draft, reviewedCommit: { commitOid: 'a'.repeat(40), parentOid: null } }
  const current = mergeWorktreeMetaForWrite(undefined, { diffComments: [draft] })
  const kept = mergeWorktreeMetaForWrite(current, { deliveredDiffCommentSnapshots: [unanchored] })
  expect(kept.diffComments).toEqual([draft])
  const keptDifferentParent = mergeWorktreeMetaForWrite(kept, {
    deliveredDiffCommentSnapshots: [wrongParent]
  })
  expect(keptDifferentParent.diffComments).toEqual([draft])
  // A legacy list writer never saw the anchor it would be deleting.
  const keptFromLegacy = mergeWorktreeMetaForWrite(keptDifferentParent, {
    diffCommentsBase: [unanchored],
    diffComments: []
  })
  expect(keptFromLegacy.diffComments).toEqual([draft])
  const cleaned = mergeWorktreeMetaForWrite(keptFromLegacy, {
    deliveredDiffCommentSnapshots: [{ ...draft, reviewedCommit: { ...draft.reviewedCommit! } }]
  })
  expect(cleaned.diffComments).toEqual([])
})
