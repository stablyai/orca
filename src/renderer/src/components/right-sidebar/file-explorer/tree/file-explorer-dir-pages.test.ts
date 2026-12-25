import { describe, expect, it } from 'vitest'
import {
  appendFileExplorerDirPage,
  fileExplorerDirDepth,
  fileExplorerListingToDirCache
} from './file-explorer-dir-pages'
import { createFileExplorerRowProjection } from './file-explorer-row-projection'
import { fileExplorerDirsDueForMore } from './use-file-explorer-load-more'
import type { DirCache, TreeNode } from './file-explorer-types'

describe('fileExplorerDirDepth', () => {
  it('keeps a backslash inside a POSIX folder name', () => {
    expect(fileExplorerDirDepth('/repo', '/repo/docs\\drafts')).toBe(0)
  })

  it('splits on backslashes under a Windows root', () => {
    expect(fileExplorerDirDepth('C:\\repo', 'C:\\repo\\a\\b')).toBe(1)
  })
})

describe('fileExplorerListingToDirCache and appendFileExplorerDirPage metadataRequested', () => {
  it('propagates metadataRequested only when every merged page requested metadata', () => {
    const owner = { kind: 'local' } as const
    const page1 = fileExplorerListingToDirCache(
      {
        entries: [{ name: 'a.ts', isDirectory: false, isSymlink: false }],
        operationOwner: owner,
        paged: true,
        more: { after: { name: 'a.ts', isDirectory: false } },
        metadataRequested: true
      },
      '/repo',
      -1,
      '/repo'
    )
    expect(page1.metadataRequested).toBe(true)

    const mergedWithMeta = appendFileExplorerDirPage(
      page1,
      {
        entries: [{ name: 'b.ts', isDirectory: false, isSymlink: false }],
        operationOwner: owner,
        paged: true,
        metadataRequested: true
      },
      '/repo',
      -1,
      '/repo'
    )
    expect(mergedWithMeta.metadataRequested).toBe(true)

    const mergedWithoutMeta = appendFileExplorerDirPage(
      page1,
      {
        entries: [{ name: 'c.ts', isDirectory: false, isSymlink: false }],
        operationOwner: owner,
        paged: true
      },
      '/repo',
      -1,
      '/repo'
    )
    expect(mergedWithoutMeta.metadataRequested).toBeUndefined()
  })
})

describe('fileExplorerDirsDueForMore', () => {
  function makeChildren(count: number): TreeNode[] {
    return Array.from({ length: count }, (_, i) => {
      const name = `file-${String(i + 1).padStart(3, '0')}.ts`
      return {
        name,
        path: `/repo/${name}`,
        relativePath: name,
        isDirectory: false,
        depth: 0
      }
    })
  }

  it('does not trigger eager load-more at the top of the viewport under descending sort', () => {
    const children = makeChildren(200)
    const dirCache: Record<string, DirCache> = {
      '/repo': {
        children,
        paged: true,
        more: { after: { name: 'file-200.ts', isDirectory: false } }
      }
    }
    // Descending sort places cache.children.at(-1) (file-200.ts) at row 0 and file-001.ts at row 199.
    const descendingProjection = createFileExplorerRowProjection(children.toReversed())

    expect(fileExplorerDirsDueForMore(dirCache, new Set(), descendingProjection, 20)).toEqual([])
    expect(fileExplorerDirsDueForMore(dirCache, new Set(), descendingProjection, 148)).toEqual([])
    expect(fileExplorerDirsDueForMore(dirCache, new Set(), descendingProjection, 149)).toEqual([
      '/repo'
    ])
  })

  it('waits when a partly listed folder has no visible rows in the projection', () => {
    const children = makeChildren(10)
    const dirCache: Record<string, DirCache> = {
      '/repo/sub': {
        children,
        paged: true,
        more: { after: { name: 'file-010.ts', isDirectory: false } }
      }
    }
    const emptyProjection = createFileExplorerRowProjection([])
    expect(fileExplorerDirsDueForMore(dirCache, new Set(), emptyProjection, 50)).toEqual([])
  })
})
