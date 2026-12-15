// @vitest-environment happy-dom
// Perf contract for the live Explorer watch (#49637 reland): checking whether a rename destination
// is a folder still on its first read costs O(1) per rename, not a scan of every tracked read.
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type * as CrossPlatformPathModule from '../../../../../../shared/file-access/cross-platform-path'
import type * as DirectoryListingModule from '../tree/file-explorer-directory-listing'
import type { FileExplorerDirectoryListing } from '../tree/file-explorer-directory-listing'
import type { FsChangeEvent } from '../../../../../../shared/file-watch/filesystem-change-event'

const counter = vi.hoisted(() => {
  const state: { normalizations: number } = { normalizations: 0 }
  return state
})
vi.mock('../../../../../../shared/file-access/cross-platform-path', async (importOriginal) => {
  const original = await importOriginal<typeof CrossPlatformPathModule>()
  return {
    ...original,
    normalizeRuntimePathForComparison: (value: string) => {
      counter.normalizations++
      return original.normalizeRuntimePathForComparison(value)
    }
  }
})
vi.mock('../tree/file-explorer-directory-listing', async (importOriginal) => ({
  ...(await importOriginal<typeof DirectoryListingModule>()),
  readFileExplorerDirectory: () => new Promise<FileExplorerDirectoryListing>(() => {})
}))

import { useFileExplorerTree } from '../tree/useFileExplorerTree'
import { processFileExplorerFsPayload } from './file-explorer-watch-reconcile'

let workspaces = 0
afterEach(() => cleanup())

/** Renames into the tree with `outstanding` first reads held; returns work and requested reads. */
function renameWithOutstandingReads(
  root: string,
  separator: string,
  {
    renames,
    outstanding,
    extra = []
  }: { renames: number; outstanding: number; extra?: FsChangeEvent[] }
): { normalizations: number; requested: string[] } {
  const hook = renderHook(() => useFileExplorerTree(root, new Set(), `perf-${++workspaces}`))
  act(() => {
    for (let index = 0; index < outstanding; index++) {
      void hook.result.current.loadDir(`${root}${separator}Out${index}`, 0)
    }
  })
  const events: FsChangeEvent[] = Array.from({ length: renames }, (_, index) => ({
    kind: 'rename',
    absolutePath: `${root}${separator}dest${index}`,
    oldAbsolutePath: `${root}${separator}src${index}`
  }))
  events.push(...extra)
  const requested: string[] = []
  counter.normalizations = 0
  act(() => {
    processFileExplorerFsPayload({
      payload: { worktreePath: root, events },
      currentWorktreePath: root,
      worktreeId: 'W',
      // The snapshot before the pending rows render: only the tracker knows these folders.
      cache: {},
      expanded: new Set(),
      setDirCache: hook.result.current.setDirCache,
      setSelectedPath: () => {},
      refreshDir: (dirPath) => requested.push(dirPath),
      refreshTree: () => {},
      invalidateDirLoads: hook.result.current.invalidateDirLoads,
      isDirLoadOutstanding: hook.result.current.isDirLoadOutstanding
    })
  })
  const normalizations = counter.normalizations
  hook.unmount()
  return { normalizations, requested }
}

describe('rename destinations against outstanding first reads', () => {
  it('costs a constant per rename however many reads are outstanding', () => {
    const work = (renames: number, outstanding: number): number =>
      renameWithOutstandingReads('C:\\Repo', '\\', { renames, outstanding }).normalizations

    const perRename = (work(1_000, 10) - work(200, 10)) / 800
    const perOutstandingRead = (work(200, 400) - work(200, 10)) / 390
    // A scan per rename would add about 200 normalizations per outstanding read here.
    expect(perRename).toBeLessThanOrEqual(30)
    expect(perOutstandingRead).toBeLessThanOrEqual(4)
  })

  it('replaces an outstanding first read named under other casing, and nothing else', () => {
    const { requested } = renameWithOutstandingReads('C:\\Repo', '\\', {
      renames: 50,
      outstanding: 20,
      extra: [{ kind: 'rename', absolutePath: 'c:\\repo\\OUT7', oldAbsolutePath: 'c:\\repo\\x' }]
    })
    expect(requested.filter((dirPath) => dirPath.includes('Out'))).toEqual(['C:\\Repo\\Out7'])
    expect(requested.some((dirPath) => dirPath.includes('dest'))).toBe(false)
  })

  it('matches a WSL distro case-insensitively but its path tail exactly', () => {
    const root = '//wsl.localhost/Ubuntu/home/u/repo'
    const { requested } = renameWithOutstandingReads(root, '/', {
      renames: 0,
      outstanding: 3,
      extra: [
        { kind: 'rename', absolutePath: `${root}/out1`, oldAbsolutePath: `${root}/x` },
        {
          kind: 'rename',
          absolutePath: '//wsl.localhost/UBUNTU/home/u/repo/Out2',
          oldAbsolutePath: `${root}/y`
        }
      ]
    })
    expect(
      requested.filter((dirPath) => dirPath.includes('/Out') || dirPath.includes('/out'))
    ).toEqual([`${root}/Out2`])
  })
})
