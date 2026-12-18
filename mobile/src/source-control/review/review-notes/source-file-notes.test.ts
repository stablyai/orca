import { expect, it } from 'vitest'
import {
  normalizeMobileDiffComments,
  removeDeliveredMobileDiffComments,
  sendableMobileDiffComments
} from './mobile-diff-comments'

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

it('keeps desktop source-file notes out of mobile diff sends and delivery cleanup', () => {
  const saved = normalizeMobileDiffComments(
    [
      {
        id: 'editor-note',
        filePath: 'index.ts',
        source: 'markdown',
        lineNumber: 1,
        body: 'Review the import.',
        createdAt: 1
      },
      {
        id: 'diff-note',
        filePath: 'index.ts',
        source: 'diff',
        lineNumber: 1,
        body: 'Review this change.',
        createdAt: 2
      }
    ],
    'workspace'
  )

  expect(sendableMobileDiffComments(saved, new Set()).map((comment) => comment.id)).toEqual([
    'diff-note'
  ])
  expect(removeDeliveredMobileDiffComments(saved, saved).map((comment) => comment.id)).toEqual([
    'editor-note'
  ])
})
