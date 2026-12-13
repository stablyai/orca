import { expect, it } from 'vitest'
import { normalizeMobileDiffComments } from './mobile-diff-comments'

it('preserves a desktop source-file note through the phone metadata round trip', () => {
  const saved = {
    id: 'desktop-note',
    worktreeId: 'workspace',
    filePath: 'src/legacy.ts',
    source: 'file',
    startLine: 3,
    lineNumber: 5,
    selectedText: 'return read(input)',
    body: 'Handle missing input.',
    createdAt: 1,
    side: 'modified'
  } as const
  expect(normalizeMobileDiffComments(JSON.parse(JSON.stringify([saved])), 'workspace')).toEqual([
    {
      id: 'desktop-note',
      worktreeId: 'workspace',
      filePath: 'src/legacy.ts',
      source: 'file',
      startLine: 3,
      lineNumber: 5,
      selectedText: 'return read(input)',
      body: 'Handle missing input.',
      createdAt: 1,
      side: 'modified'
    }
  ])
})
