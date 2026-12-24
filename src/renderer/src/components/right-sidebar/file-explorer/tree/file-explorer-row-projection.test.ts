import { describe, expect, it } from 'vitest'
import { updateFileExplorerSelection } from '../selection/file-explorer-selection'
import {
  createFileExplorerRowProjection,
  createFileExplorerRowProjectionFromParts
} from './file-explorer-row-projection'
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

  it('finds a folder inside a compact row under the other spelling', () => {
    const outer = { ...ROW, name: 'cafe\u0301', path: '/r/cafe\u0301', isDirectory: true }
    const inner = { ...outer, name: 'src', path: `${outer.path}/src`, depth: 1 }
    const compact = createFileExplorerRowProjectionFromParts(
      [{ ...inner, segments: [outer, inner] }],
      new Map([outer, inner].map((node) => [node.path, node]))
    )
    expect(compact.resolveListedPath('/r/caf\u00e9', { foldUnicode: true })).toBe(outer.path)
  })
})

function dir(relativePath: string, depth: number): TreeNode {
  return {
    name: relativePath.split('/').pop() ?? relativePath,
    path: `/repo/${relativePath}`,
    relativePath,
    isDirectory: true,
    depth
  }
}

describe('file explorer row projection ordered paths', () => {
  it('ranges across every compact segment in tree order', () => {
    const com = dir('com', 0)
    const example = dir('com/example', 1)
    const app = dir('com/example/app', 2)
    const leaf: TreeNode = { ...dir('com/example/app/Main.java', 3), isDirectory: false }
    const projection = createFileExplorerRowProjectionFromParts(
      [{ ...app, segments: [com, example, app] }, leaf],
      new Map([com, example, app, leaf].map((node) => [node.path, node]))
    )

    const ranged = updateFileExplorerSelection(
      { activePath: com.path, anchorPath: com.path, selectedPaths: new Set([com.path]) },
      projection.getOrderedPaths(),
      leaf.path,
      'range'
    )

    expect([...ranged.selectedPaths]).toEqual([com.path, example.path, app.path, leaf.path])
  })
})
