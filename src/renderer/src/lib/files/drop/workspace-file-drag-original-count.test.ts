import { afterEach, expect, it } from 'vitest'
import {
  clearActiveWorkspaceFileDragForTest,
  readWorkspaceFileDragPaths,
  writeWorkspaceFileDragPaths
} from './workspace-file-drag'

afterEach(clearActiveWorkspaceFileDragForTest)

it('retains the original selection count when descendants collapse', () => {
  const values = new Map<string, string>()
  const transfer = {
    setData: (type: string, value: string) => {
      values.set(type, value)
    },
    getData: (type: string) => values.get(type) ?? ''
  }
  writeWorkspaceFileDragPaths(transfer, ['/repo/docs', '/repo/docs/note.md'])
  expect(readWorkspaceFileDragPaths(transfer, { includeOriginalPathCount: true })).toMatchObject({
    status: 'accepted',
    originalPathCount: 2,
    pathCount: 1,
    paths: ['/repo/docs']
  })
})
