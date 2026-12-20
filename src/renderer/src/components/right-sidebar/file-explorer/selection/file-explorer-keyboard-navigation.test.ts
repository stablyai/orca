// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest'
import { createFileExplorerRowProjectionFromParts } from '../tree/file-explorer-row-projection'
import type { TreeNode } from '../tree/file-explorer-types'
import { applyFileExplorerNavigation } from './file-explorer-keyboard-navigation'

function dir(relativePath: string, depth: number): TreeNode {
  return {
    name: relativePath.split('/').pop() ?? relativePath,
    path: `/repo/${relativePath}`,
    relativePath,
    isDirectory: true,
    depth
  }
}

describe('compact folder arrow navigation', () => {
  afterEach(() => {
    document.body.innerHTML = ''
  })

  it('Left on the first compact segment collapses that folder, not the row tail', () => {
    const first = dir('a', 0)
    const middle = dir('a/b', 1)
    const tail = dir('a/b/c', 2)
    const projection = createFileExplorerRowProjectionFromParts(
      [{ ...tail, segments: [first, middle, tail] }],
      new Map([first, middle, tail].map((node) => [node.path, node]))
    )
    const button = document.createElement('button')
    button.dataset.compactPath = first.path
    document.body.append(button)
    button.focus()

    const collapsed: string[] = []
    const handled = applyFileExplorerNavigation(
      {
        rowProjection: projection,
        activeWorktreeId: 'wt',
        selectedNode: tail,
        isExpanded: () => true,
        canToggleDirectories: true,
        findFocusedIndex: () => 0,
        handlers: {
          moveSelection: () => {},
          toggleDir: (_worktreeId, dirPath) => {
            collapsed.push(dirPath)
          },
          scrollToIndex: () => {},
          focusRowAtIndex: () => {}
        }
      },
      new KeyboardEvent('keydown', { key: 'ArrowLeft' })
    )

    expect(handled).toBe(true)
    expect(collapsed).toEqual([first.path])
  })
})
