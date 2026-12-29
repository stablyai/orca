import { expect, it } from 'vitest'
import { remapDiffCommentDraft } from './diff-comment-draft-remap'

it('keeps a draft on its code when a push also changes lines above and below it', () => {
  const before = ['a', 'total = price', 'return total', 'b']
  const after = ['x', 'y', 'total = price', 'return total', 'z']
  expect(remapDiffCommentDraft({ lineNumber: 2 }, before, after)).toEqual({ lineNumber: 3 })
  expect(remapDiffCommentDraft({ startLine: 2, lineNumber: 3 }, before, after)).toEqual({
    startLine: 3,
    lineNumber: 4
  })
})

it('never guesses between repeated lines in the changed code', () => {
  const kept = { lineNumber: 2 }
  expect(remapDiffCommentDraft(kept, ['a', '}', 'b'], ['x', 'y', '}', '}', 'z'])).toEqual(kept)
  expect(remapDiffCommentDraft(kept, ['a', '}', 'b', '}', 'c'], ['x', 'y', 'z', '}', 'w'])).toEqual(
    kept
  )
})

it('keeps a range comment off a new list entry with the same opening line', () => {
  const before = ['items = [', '  {', '    sku: "tea"', '  },', ']']
  const after = [
    'items = [',
    '  {',
    '    sku: "coffee"',
    '  },',
    '  {',
    '    sku: "tea"',
    '  },',
    ']'
  ]
  const original = { startLine: 2, lineNumber: 4 }
  const moved = { startLine: 5, lineNumber: 7 }
  expect(remapDiffCommentDraft(original, before, after)).toEqual(moved)
  expect(remapDiffCommentDraft(moved, after, before)).toEqual(original)
})

it('keeps a range comment on its entry when new entries arrive on both sides', () => {
  // Why: the shared opening and closing lines used to stretch the range over both new entries.
  const entry = (name: string) => ['  {', `    sku: "${name}"`, '  },']
  const before = ['items = [', ...entry('tea'), ']']
  const after = ['items = [', ...entry('coffee'), ...entry('tea'), ...entry('milk'), ']']
  const original = { startLine: 2, lineNumber: 4 }
  const moved = { startLine: 5, lineNumber: 7 }
  expect(remapDiffCommentDraft(original, before, after)).toEqual(moved)
  expect(remapDiffCommentDraft(moved, after, before)).toEqual(original)
})
