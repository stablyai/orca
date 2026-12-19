import { describe, expect, it } from 'vitest'
import { remapDiffCommentDraft } from './diff-comment-draft-remap'

describe('remapDiffCommentDraft', () => {
  const lines = ['one', 'two', 'three', 'four', 'five']

  it('keeps drafts above the edit and shifts drafts below it by the line-count delta', () => {
    const edited = ['one', 'two', 'inserted', 'also inserted', 'three', 'four', 'five']
    expect(remapDiffCommentDraft({ lineNumber: 2 }, lines, edited)).toEqual({ lineNumber: 2 })
    expect(remapDiffCommentDraft({ lineNumber: 4 }, lines, edited)).toEqual({ lineNumber: 6 })
    expect(
      remapDiffCommentDraft({ startLine: 4, lineNumber: 5 }, lines, ['one', 'four', 'five'])
    ).toEqual({ startLine: 2, lineNumber: 3 })
    expect(remapDiffCommentDraft({ lineNumber: 3 }, lines, lines)).toEqual({ lineNumber: 3 })
  })

  it('keeps a draft inside the edited lines at its carried position', () => {
    const edited = ['one', 'two', 'three edited', 'four', 'five']
    expect(remapDiffCommentDraft({ lineNumber: 3 }, lines, edited)).toEqual({ lineNumber: 3 })
    expect(remapDiffCommentDraft({ startLine: 2, lineNumber: 3 }, lines, edited)).toEqual({
      startLine: 2,
      lineNumber: 3
    })
    expect(remapDiffCommentDraft({ startLine: 2, lineNumber: 4 }, lines, edited)).toEqual({
      startLine: 2,
      lineNumber: 4
    })
  })

  it('clamps a carried position inside the edit to the refreshed file', () => {
    expect(
      remapDiffCommentDraft({ startLine: 4, lineNumber: 5 }, lines, ['one', 'two edited'])
    ).toEqual({ startLine: 2, lineNumber: 2 })
  })

  it('does not jump an edited line to an unchanged duplicate elsewhere in the file', () => {
    const before = Array.from({ length: 50 }, (_, index) => `line ${index + 1}`)
    before[9] = 'return null;'
    before[39] = 'return null;'
    const after = [...before]
    after[9] = 'return undefined;'
    expect(remapDiffCommentDraft({ lineNumber: 10 }, before, after)).toEqual({ lineNumber: 10 })
  })

  it('follows the real shift when lines are inserted above a repeated line', () => {
    const before = ['a', 'return null;', 'b', 'return null;', 'c']
    const after = ['new', ...before]
    expect(remapDiffCommentDraft({ lineNumber: 4 }, before, after)).toEqual({ lineNumber: 5 })
    expect(remapDiffCommentDraft({ lineNumber: 2 }, before, after)).toEqual({ lineNumber: 3 })
  })

  it('grows a range around inserted lines and follows deletions above it', () => {
    const before = ['a', 'b', 'c', 'd']
    const range = { startLine: 2, lineNumber: 3 }
    expect(remapDiffCommentDraft(range, before, ['a', 'b', 'new', 'c', 'd'])).toEqual({
      startLine: 2,
      lineNumber: 4
    })
    expect(remapDiffCommentDraft(range, before, ['b', 'c', 'd'])).toEqual({
      startLine: 1,
      lineNumber: 2
    })
  })
})
