import { expect, it } from 'vitest'
import type { DiffComment } from '#shared/file-review/diff-comment-types'
import { remapDiffCommentDraft } from './diff-comment-draft-remap'
import { findDiffCommentLine } from './diff-comment-excerpt'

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

it('shows a saved note at another line only when its whole code is there and nowhere else', () => {
  const note: DiffComment = {
    id: 'note',
    worktreeId: 'worktree',
    filePath: 'total.ts',
    source: 'diff',
    side: 'modified',
    body: 'Add tax',
    createdAt: 0,
    selectedText: '  return total',
    lineNumber: 2
  }
  const modelOf = (...lines: string[]): Parameters<typeof findDiffCommentLine>[0] => ({
    getLineCount: () => lines.length,
    getLineContent: (line) => lines[line - 1],
    getLinesContent: () => lines,
    getVersionId: () => 1
  })
  const lineOf = (...lines: string[]): number => findDiffCommentLine(modelOf(...lines), note)
  expect(lineOf('new', 'a', 'b', '  return total')).toBe(4)
  expect(lineOf('  return total', 'a', 'b', '  return total')).toBe(2)
  expect(lineOf('a', 'b', '  return total + tax', 'return total')).toBe(2)
  const range = { ...note, selectedText: '{\n  b', startLine: 1 }
  expect(findDiffCommentLine(modelOf('{', '  a', '{', '  b'), range)).toBe(4)
  const cut = `${'x'.repeat(500)}\u2026`
  const longLine = { ...note, selectedText: cut }
  expect(findDiffCommentLine(modelOf('a', `${'x'.repeat(500)}suffix`, cut), longLine)).toBe(2)
})
