// @vitest-environment happy-dom
import { cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DirCache } from './file-explorer-types'
import {
  resetFileExplorerSortOrderCacheForTests,
  setFileExplorerSortOrder,
  useFileExplorerSortOrder,
  useFileExplorerSortTimestampRefresh
} from './file-explorer-sort-store'

describe('file-explorer-sort-store', () => {
  beforeEach(() => {
    window.localStorage.clear()
    resetFileExplorerSortOrderCacheForTests()
  })

  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
    window.localStorage.clear()
    resetFileExplorerSortOrderCacheForTests()
  })

  it('preserves unsaved in-memory preferences across resubscribe when setItem fails', () => {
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

  it('avoids full refresh under Created sort when valid birthtimeMs is present and re-enables backfill after metadata-free refresh', () => {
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
})
