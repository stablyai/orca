import { describe, expect, it } from 'vitest'
import { updateFileExplorerSelection } from '../selection/file-explorer-selection'
import { createFileExplorerRowProjectionFromParts } from './file-explorer-row-projection'
import type { TreeNode } from './file-explorer-types'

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
