import { describe, expect, it } from 'vitest'
import type { DirCache, TreeNode } from '@/lib/files/explorer/file-explorer-types'
import { addLinkedFolders, collectListedFolders } from './listed-folder-paths'

function folder(path: string, relativePath: string, extra: Partial<TreeNode> = {}): TreeNode {
  return {
    name: path.split(/[\\/]/).pop() ?? path,
    path,
    relativePath,
    isDirectory: true,
    depth: relativePath.split('/').length - 1,
    ...extra
  }
}

describe('collectListedFolders', () => {
  it('keeps Windows children of the active workspace', () => {
    const dirCache: Record<string, DirCache> = {
      'C:\\repo': {
        children: [
          folder('C:\\repo\\empty', 'empty'),
          folder('C:\\repo\\src', 'src'),
          { ...folder('C:\\repo\\a.txt', 'a.txt'), isDirectory: false }
        ]
      },
      'C:\\repo\\src': {
        children: [folder('C:\\repo\\src\\deep', 'src/deep')]
      }
    }

    expect(collectListedFolders(dirCache, 'C:\\repo').sort()).toEqual(['empty', 'src', 'src/deep'])
  })

  it('drops Windows folders from a sibling workspace with a shared prefix', () => {
    const dirCache: Record<string, DirCache> = {
      'C:\\repo-other': {
        children: [folder('C:\\repo-other\\only-b', 'only-b')]
      }
    }

    expect(collectListedFolders(dirCache, 'C:\\repo')).toEqual([])
  })

  it('derives relative paths from the active root for a nested workspace', () => {
    // The tree of `/repo` listed `sub/only-a`; the active workspace is now `/repo/sub`.
    const dirCache: Record<string, DirCache> = {
      '/repo/sub': { children: [folder('/repo/sub/only-a', 'sub/only-a')] },
      '/repo': {
        children: [folder('/repo/sub', 'sub'), folder('/repo/top', 'top')]
      }
    }

    expect(collectListedFolders(dirCache, '/repo/sub')).toEqual(['only-a'])
  })

  it('skips cache entries owned by another host', () => {
    const local = { kind: 'local' } as const
    const ssh = { kind: 'ssh', connectionId: 'c1' } as const
    const dirCache: Record<string, DirCache> = {
      '/repo': {
        operationOwner: ssh,
        children: [folder('/repo/remote-only', 'remote-only', { operationOwner: ssh })]
      },
      '/repo/src': {
        operationOwner: local,
        children: [folder('/repo/src/local', 'src/local', { operationOwner: local })]
      }
    }

    expect(collectListedFolders(dirCache, '/repo', { operationOwner: local })).toEqual([
      'src/local'
    ])
  })

  it('drops cached folders the tree knows are ignored, including their children', () => {
    const dirCache: Record<string, DirCache> = {
      '/repo': {
        children: [folder('/repo/node_modules', 'node_modules'), folder('/repo/src', 'src')]
      },
      '/repo/node_modules': {
        children: [folder('/repo/node_modules/pkg', 'node_modules/pkg')]
      }
    }

    expect(
      collectListedFolders(dirCache, '/repo', {
        ignoredSet: new Set(['node_modules'])
      })
    ).toEqual(['src'])
  })

  it('skips folders listed through a link out of the project', () => {
    const dirCache: Record<string, DirCache> = {
      '/repo': {
        children: [folder('/repo/linked', 'linked', { outsideProject: true })]
      }
    }

    expect(collectListedFolders(dirCache, '/repo')).toEqual([])
  })
})

describe('addLinkedFolders', () => {
  it('keeps opened links after a complete walk, but not cached folders the walk lacks', () => {
    const link = { isSymlink: true }
    const dirCache: Record<string, DirCache> = {
      '/repo': {
        children: [
          folder('/repo/src', 'src'),
          folder('/repo/deleted', 'deleted'),
          folder('/repo/link', 'link', link)
        ]
      },
      '/repo/link': { children: [folder('/repo/link/empty', 'link/empty')] },
      '/repo/deleted': { children: [folder('/repo/deleted/gone', 'deleted/gone', link)] },
      '/repo/src': { children: [folder('/repo/src/alias', 'src/alias', link)] }
    }
    const linked = collectListedFolders(dirCache, '/repo', { linksOnly: true })

    expect([...addLinkedFolders(['src'], linked, '')].sort()).toEqual([
      'link',
      'link/empty',
      'src',
      'src/alias'
    ])
    expect(addLinkedFolders([], linked, 'src')).toEqual(['src/alias'])
  })
})
