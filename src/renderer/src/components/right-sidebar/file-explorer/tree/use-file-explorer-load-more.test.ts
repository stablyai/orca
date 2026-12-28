import { describe, expect, it } from 'vitest'
import type { DirCache, TreeNode } from '@/lib/files/explorer/file-explorer-types'
import { fileExplorerDirsDueForMore } from './use-file-explorer-load-more'
import { createVisibleFileExplorerRowProjection } from './useFileExplorerVisibleRowProjection'

const root = '/repo'
const node = (path: string, isDirectory = false): TreeNode => ({
  name: path.split('/').at(-1) ?? path,
  path: `${root}/${path}`,
  relativePath: path,
  isDirectory,
  depth: path.split('/').length - 1
})
/** A partly listed folder: the host holds more entries after these. */
const partial = (children: TreeNode[]): DirCache => ({
  children,
  more: { after: { name: children.at(-1)?.name ?? '', isDirectory: false } }
})

function due(dirCache: Record<string, DirCache>, expanded: string[], renderedEndIndex: number) {
  const open = new Set(expanded.map((path) => `${root}/${path}`))
  const projection = createVisibleFileExplorerRowProjection(
    { dirCache, expanded: open, worktreePath: root },
    {
      compactFolders: false,
      ignoredSet: new Set(),
      showDotfiles: false,
      showGitIgnoredFiles: true
    }
  )
  return fileExplorerDirsDueForMore(dirCache, new Set(), projection, renderedEndIndex, {
    expanded: open,
    displayRootPath: root
  })
}

describe('reading on when a listed batch ends in hidden entries', () => {
  it('reads on, so later files are not left unreachable', () => {
    // Every listed entry hidden: no row is rendered at all.
    expect(due({ [root]: partial([node('.a'), node('.b')]) }, [], -1)).toEqual([root])
    // A shown row before the hidden tail.
    expect(due({ [root]: partial([node('a.ts'), node('.b')]) }, [], 0)).toEqual([root])
  })

  it('leaves a collapsed folder alone until it is opened', () => {
    const dirCache = {
      [root]: { children: [node('big', true)] },
      [`${root}/big`]: partial([node('big/.a')])
    }
    expect(due(dirCache, [], 0)).toEqual([])
    expect(due(dirCache, ['big'], 0)).toEqual([`${root}/big`])
  })
})
