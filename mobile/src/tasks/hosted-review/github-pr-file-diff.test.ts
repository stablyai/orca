import { expect, it } from 'vitest'
import { buildGitHubPrFileDiffPreview } from './github-pr-file-diff'

it('keeps Git line numbers for review comments when an LF file has a stray CR', () => {
  const { lines } = buildGitHubPrFileDiffPreview('a\rb\nc', 'a\rb\nX')
  expect(lines).toEqual([
    { key: '0:context:1:1', kind: 'context', oldLineNumber: 1, newLineNumber: 1, text: 'a\rb' },
    { key: '1:removed:2', kind: 'removed', oldLineNumber: 2, text: 'c' },
    { key: '2:added:2', kind: 'added', newLineNumber: 2, text: 'X' }
  ])
})
