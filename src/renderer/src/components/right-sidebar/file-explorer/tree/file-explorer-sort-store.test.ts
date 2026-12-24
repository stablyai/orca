// @vitest-environment happy-dom
import { cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DirCache } from './file-explorer-types'

async function loadSortStore() {
  return import('./file-explorer-sort-store')
}

describe('file-explorer-sort-store', () => {
  beforeEach(() => {
    vi.resetModules()
    window.localStorage.clear()
  })

  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
    window.localStorage.clear()
  })

  it('preserves unsaved in-memory preferences across resubscribe when setItem fails', async () => {
    const { setFileExplorerSortOrder, useFileExplorerSortOrder } = await loadSortStore()
    window.localStorage.setItem(
      'orca.fileExplorer.sortOrder',
      JSON.stringify({ by: 'name', direction: 'asc', foldersFirst: true })
    )
    const first = renderHook(() => useFileExplorerSortOrder())
    expect(first.result.current[0].by).toBe('name')

    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError')
    })
    setFileExplorerSortOrder({ by: 'modified', direction: 'desc', foldersFirst: true })
    first.unmount()

    const second = renderHook(() => useFileExplorerSortOrder())
    expect(second.result.current[0].by).toBe('modified')
    second.unmount()
  })

  it('avoids full refresh under Created sort when valid birthtimeMs is present and re-enables backfill after metadata-free refresh', async () => {
    const { useFileExplorerSortTimestampRefresh } = await loadSortStore()
    const refreshTree = vi.fn().mockResolvedValue(undefined)
    const createdCache: Record<string, DirCache> = {
      '/r': {
        children: [
          {
            name: 'a.ts',
            path: '/r/a.ts',
            relativePath: 'a.ts',
            isDirectory: false,
            isSymlink: false,
            birthtimeMs: 100,
            depth: 0
          }
        ]
      }
    }
    const initialProps: {
      sortBy: 'created' | 'modified' | 'name'
      dirCache: Record<string, DirCache>
    } = {
      sortBy: 'created',
      dirCache: createdCache
    }
    const { rerender, unmount } = renderHook(
      ({
        sortBy,
        dirCache
      }: {
        sortBy: 'created' | 'modified' | 'name'
        dirCache: Record<string, DirCache>
      }) => useFileExplorerSortTimestampRefresh(sortBy, '/r', dirCache, refreshTree),
      { initialProps }
    )
    expect(refreshTree).not.toHaveBeenCalled()

    // Partial listing (one undated entry) triggers one refresh, then holds the attempt.
    const partialCache: Record<string, DirCache> = {
      '/r': {
        children: [
          {
            name: 'a.ts',
            path: '/r/a.ts',
            relativePath: 'a.ts',
            isDirectory: false,
            isSymlink: false,
            mtimeMs: 10,
            depth: 0
          },
          {
            name: 'broken-link',
            path: '/r/broken-link',
            relativePath: 'broken-link',
            isDirectory: false,
            isSymlink: true,
            depth: 0
          }
        ]
      }
    }
    rerender({ sortBy: 'modified', dirCache: partialCache })
    expect(refreshTree).toHaveBeenCalledTimes(1)

    // Metadata-free refresh replaces the partial listing with zero timestamps; returning to Modified backfills again.
    const noMetaCache: Record<string, DirCache> = {
      '/r': {
        children: [
          {
            name: 'a.ts',
            path: '/r/a.ts',
            relativePath: 'a.ts',
            isDirectory: false,
            isSymlink: false,
            depth: 0
          }
        ]
      }
    }
    rerender({ sortBy: 'name', dirCache: noMetaCache })
    rerender({ sortBy: 'modified', dirCache: noMetaCache })
    expect(refreshTree).toHaveBeenCalledTimes(2)

    // Individual invalidated child timestamp in a partial listing also re-enables backfill.
    const refilledPartialCache: Record<string, DirCache> = {
      '/r': {
        children: [
          {
            name: 'a.ts',
            path: '/r/a.ts',
            relativePath: 'a.ts',
            isDirectory: false,
            isSymlink: false,
            mtimeMs: 10,
            depth: 0
          },
          {
            name: 'b.ts',
            path: '/r/b.ts',
            relativePath: 'b.ts',
            isDirectory: false,
            isSymlink: false,
            mtimeMs: 20,
            depth: 0
          },
          {
            name: 'broken-link',
            path: '/r/broken-link',
            relativePath: 'broken-link',
            isDirectory: false,
            isSymlink: true,
            depth: 0
          }
        ]
      }
    }
    rerender({ sortBy: 'modified', dirCache: refilledPartialCache })
    expect(refreshTree).toHaveBeenCalledTimes(2)

    const singleInvalidatedCache: Record<string, DirCache> = {
      '/r': {
        children: [
          {
            name: 'a.ts',
            path: '/r/a.ts',
            relativePath: 'a.ts',
            isDirectory: false,
            isSymlink: false,
            depth: 0
          },
          refilledPartialCache['/r'].children[1],
          refilledPartialCache['/r'].children[2]
        ]
      }
    }
    rerender({ sortBy: 'modified', dirCache: singleInvalidatedCache })
    expect(refreshTree).toHaveBeenCalledTimes(3)
    unmount()
  })

  it('skips full-tree refresh when newly expanded dirs already requested metadata on a host omitting timestamps', async () => {
    const { useFileExplorerSortTimestampRefresh } = await loadSortStore()
    const refreshTree = vi.fn().mockResolvedValue(undefined)
    const rootOnly: Record<string, DirCache> = {
      '/r': {
        metadataRequested: true,
        children: [
          {
            name: 'sub',
            path: '/r/sub',
            relativePath: 'sub',
            isDirectory: true,
            depth: 0
          }
        ]
      }
    }
    const { rerender, unmount } = renderHook(
      ({ dirCache }: { dirCache: Record<string, DirCache> }) =>
        useFileExplorerSortTimestampRefresh('modified', '/r', dirCache, refreshTree),
      { initialProps: { dirCache: rootOnly } }
    )
    expect(refreshTree).not.toHaveBeenCalled()

    // Expanding another folder on the same host also sets metadataRequested: true -> no redundant refreshTree.
    rerender({
      dirCache: {
        ...rootOnly,
        '/r/sub': {
          metadataRequested: true,
          children: [
            {
              name: 'file.ts',
              path: '/r/sub/file.ts',
              relativePath: 'sub/file.ts',
              isDirectory: false,
              depth: 1
            }
          ]
        }
      }
    })
    expect(refreshTree).not.toHaveBeenCalled()
    unmount()
  })

  it('tracks timestamp coverage drops while Name sort is active so returning to Modified backfills again', async () => {
    const { useFileExplorerSortTimestampRefresh } = await loadSortStore()
    const refreshTree = vi.fn().mockResolvedValue(undefined)
    const emptyMetaCache: Record<string, DirCache> = {
      '/r': {
        children: [
          {
            name: 'a.ts',
            path: '/r/a.ts',
            relativePath: 'a.ts',
            isDirectory: false,
            isSymlink: false,
            depth: 0
          },
          {
            name: 'broken-link',
            path: '/r/broken-link',
            relativePath: 'broken-link',
            isDirectory: false,
            isSymlink: true,
            depth: 0
          }
        ]
      }
    }
    const initialProps: { sortBy: 'modified' | 'name'; dirCache: Record<string, DirCache> } = {
      sortBy: 'modified',
      dirCache: emptyMetaCache
    }
    const { rerender, unmount } = renderHook(
      ({ sortBy, dirCache }: { sortBy: 'modified' | 'name'; dirCache: Record<string, DirCache> }) =>
        useFileExplorerSortTimestampRefresh(sortBy, '/r', dirCache, refreshTree),
      { initialProps }
    )
    expect(refreshTree).toHaveBeenCalledTimes(1)

    // Switch to Name before the partial timestamped listing arrives, then a Name reread drops timestamps.
    const partialTimestampedCache: Record<string, DirCache> = {
      '/r': {
        children: [
          {
            name: 'a.ts',
            path: '/r/a.ts',
            relativePath: 'a.ts',
            isDirectory: false,
            isSymlink: false,
            mtimeMs: 100,
            depth: 0
          },
          emptyMetaCache['/r'].children[1]
        ]
      }
    }
    rerender({ sortBy: 'name', dirCache: partialTimestampedCache })
    rerender({ sortBy: 'name', dirCache: emptyMetaCache })
    expect(refreshTree).toHaveBeenCalledTimes(1)

    // Returning to Modified sees the cleared attempt and requests timestamps again.
    rerender({ sortBy: 'modified', dirCache: emptyMetaCache })
    expect(refreshTree).toHaveBeenCalledTimes(2)
    unmount()
  })

  it('retries once when re-entering time sort after a failed backfill without looping while staying in time sort', async () => {
    const { useFileExplorerSortTimestampRefresh } = await loadSortStore()
    const refreshTree = vi.fn().mockResolvedValue(undefined)
    const emptyMetaCache: Record<string, DirCache> = {
      '/r': {
        children: [
          { name: 'a.ts', path: '/r/a.ts', relativePath: 'a.ts', isDirectory: false, depth: 0 }
        ]
      }
    }
    const initialProps: { sortBy: 'modified' | 'name'; dirCache: Record<string, DirCache> } = {
      sortBy: 'modified',
      dirCache: emptyMetaCache
    }
    const { rerender, unmount } = renderHook(
      ({ sortBy, dirCache }: { sortBy: 'modified' | 'name'; dirCache: Record<string, DirCache> }) =>
        useFileExplorerSortTimestampRefresh(sortBy, '/r', dirCache, refreshTree),
      { initialProps }
    )
    expect(refreshTree).toHaveBeenCalledTimes(1)

    // Staying in Modified after a failed/superseded backfill must not loop.
    rerender({
      sortBy: 'modified',
      dirCache: { '/r': { children: [...emptyMetaCache['/r'].children] } }
    })
    expect(refreshTree).toHaveBeenCalledTimes(1)

    // Switching away to Name and back to Modified clears the prior attempt for one retry.
    rerender({ sortBy: 'name', dirCache: emptyMetaCache })
    rerender({ sortBy: 'modified', dirCache: emptyMetaCache })
    expect(refreshTree).toHaveBeenCalledTimes(2)

    // Repeated rerenders while staying in Modified still do not loop.
    rerender({
      sortBy: 'modified',
      dirCache: { '/r': { children: [...emptyMetaCache['/r'].children] } }
    })
    expect(refreshTree).toHaveBeenCalledTimes(2)
    unmount()
  })
})
