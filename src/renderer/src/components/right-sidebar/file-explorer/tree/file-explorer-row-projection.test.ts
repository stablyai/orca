import { describe, expect, it } from 'vitest'
import { createFileExplorerRowProjection } from './file-explorer-row-projection'
import type { TreeNode } from './file-explorer-types'

const NFC = 'café.ts'
const NFD = 'café.ts'
const ROW: TreeNode = {
  name: NFD,
  path: `/r/${NFD}`,
  relativePath: NFD,
  isDirectory: false,
  depth: 0
}

describe('resolveListedPath', () => {
  const projection = createFileExplorerRowProjection([ROW])

  it('finds the row stored under the other Unicode spelling when folding', () => {
    expect(projection.resolveListedPath(`/r/${NFC}`, { foldUnicode: true })).toBe(`/r/${NFD}`)
  })

  it('stays byte-exact when not folding', () => {
    expect(projection.resolveListedPath(`/r/${NFC}`, { foldUnicode: false })).toBeNull()
    expect(projection.resolveListedPath(`/r/${NFD}`, { foldUnicode: false })).toBe(`/r/${NFD}`)
  })
})
