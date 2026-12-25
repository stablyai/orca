import { describe, expect, it } from 'vitest'
import type { TreeNode } from '../tree/file-explorer-types'
import { formatFileExplorerChatReferences } from './file-explorer-selection'

function node(path: string, relativePath: string, isDirectory: boolean, outside = false): TreeNode {
  return {
    name: relativePath.split('/').pop() ?? relativePath,
    path,
    relativePath,
    isDirectory,
    depth: 0,
    ...(outside ? { outsideProject: true as const } : {})
  }
}

describe('formatFileExplorerChatReferences', () => {
  it('references files and folders as paths, quoting names that need it', () => {
    expect(
      formatFileExplorerChatReferences([
        node('/repo/src/index.ts', 'src/index.ts', false),
        node('/repo/my docs', 'my docs', true),
        node('/elsewhere/notes.md', 'notes.md', false, true)
      ])
    ).toBe('@src/index.ts @"my docs/" @/elsewhere/notes.md ')
  })

  it('uses the rebased path for a chat running in a sub-folder, but not for outside-project files', () => {
    const rebase = (path: string): string => `@../${path}`
    expect(
      formatFileExplorerChatReferences(
        [node('/repo/src/a.ts', 'src/a.ts', false), node('/x/b.md', 'b.md', false, true)],
        rebase
      )
    ).toBe('@../src/a.ts @/x/b.md ')
  })

  it('adds nothing for an empty selection', () => {
    expect(formatFileExplorerChatReferences([])).toBe('')
  })
})
