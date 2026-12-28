import { expect, it } from 'vitest'
import { remapDiffCommentDraft } from './diff-comment-draft-remap'

it('keeps asking for a line while the commented text is gone, and only then', () => {
  const before = ['a', 'total = price', 'b']
  const replaced = ['a', 'total = price * qty', 'b']
  const flagged = remapDiffCommentDraft({ lineNumber: 2 }, before, replaced, true)
  expect(flagged).toEqual({ lineNumber: 2, lineReplaced: true })
  // A later refresh that leaves the new text alone must not release the note.
  expect(remapDiffCommentDraft(flagged, replaced, replaced, true)).toEqual(flagged)
  // Edits on both sides leave line 2 as it was.
  expect(
    remapDiffCommentDraft({ lineNumber: 2 }, before, ['x', 'total = price', 'y'], true)
  ).toEqual({ lineNumber: 2 })
})
