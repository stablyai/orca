import { describe, expect, it } from 'vitest'
import { buildGitHubPrFileDiffPreview } from './github-pr-file-diff'

describe('GitHub PR file diff preview', () => {
  it('splits files that use lone CR line endings into separate diff lines', () => {
    const { lines, totalLineCount } = buildGitHubPrFileDiffPreview('a\rb\rc', 'a\rb\rX')
    expect(totalLineCount).toBe(4)
    expect(lines).toEqual([
      { key: '0:context:1:1', kind: 'context', oldLineNumber: 1, newLineNumber: 1, text: 'a' },
      { key: '1:context:2:2', kind: 'context', oldLineNumber: 2, newLineNumber: 2, text: 'b' },
      { key: '2:removed:3', kind: 'removed', oldLineNumber: 3, text: 'c' },
      { key: '3:added:3', kind: 'added', newLineNumber: 3, text: 'X' }
    ])
  })
})
