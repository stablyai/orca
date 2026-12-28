import { describe, expect, it } from 'vitest'
import { toChangedFileDiff } from './load-changed-file-diff'

const text = (originalContent: string, modifiedContent: string) => ({
  kind: 'text' as const,
  originalContent,
  modifiedContent,
  originalIsBinary: false as const,
  modifiedIsBinary: false as const
})

describe('toChangedFileDiff', () => {
  // Parsing runs on the window's own thread, so a huge file would freeze it.
  it('never parses a file past the display limit, even from a host that sent no limit', () => {
    const huge = text('', 'x\n'.repeat(120_001))
    expect(toChangedFileDiff(huge, { path: 'pnpm-lock.yaml' }, 'k')).toEqual({
      kind: 'too-large',
      reason: 'render'
    })
  })

  it('keeps the whole file, so hidden lines can be opened', () => {
    const lines = Array.from({ length: 60 }, (_, index) => `line ${index}`)
    const original = lines.join('\n')
    lines[30] = 'changed'
    const loaded = toChangedFileDiff(text(original, lines.join('\n')), { path: 'a.ts' }, 'k')
    expect(loaded.kind === 'diff' && loaded.diff.isPartial).toBe(false)
    expect(loaded.kind === 'diff' && loaded.diff.additionLines).toHaveLength(60)
  })
})
