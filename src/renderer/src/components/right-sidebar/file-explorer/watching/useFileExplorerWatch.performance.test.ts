// @vitest-environment happy-dom
// Perf contract for the live Explorer watch (#49637 reland): deletes of paths the tree never listed,
// delivered before React renders, retain nothing and cost the same per batch however many arrive.
import { act, cleanup } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as CrossPlatformPathModule from '../../../../../../shared/file-access/cross-platform-path'
import type * as WatcherReconcileModule from './file-explorer-watcher-reconcile'
import type * as DirectoryListingModule from '../tree/file-explorer-directory-listing'
import type { FileExplorerDirectoryListing } from '../tree/file-explorer-directory-listing'
import type { FsChangedPayload } from '../../../../../../shared/file-watch/filesystem-change-event'

const LISTED_DIRS = 40
const counter = vi.hoisted(() => {
  const state = { normalizations: 0, purgeChecks: 0 }
  return state
})
const reads = vi.hoisted(() => {
  const state: { started: string[]; heldRoot: Promise<FileExplorerDirectoryListing> | null } = {
    started: [],
    heldRoot: null
  }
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
vi.mock('./file-explorer-watcher-reconcile', async (importOriginal) => {
  const original = await importOriginal<typeof WatcherReconcileModule>()
  return {
    ...original,
    purgeDirCacheEntries: ((setCache, shouldPurge, snapshot) =>
      original.purgeDirCacheEntries(
        setCache,
        (path) => {
          counter.purgeChecks += 1
          return shouldPurge(path)
        },
        snapshot
      )) satisfies typeof original.purgeDirCacheEntries
  }
})
vi.mock('../tree/file-explorer-directory-listing', async (importOriginal) => ({
  ...(await importOriginal<typeof DirectoryListingModule>()),
  readFileExplorerDirectory: (
    _worktreeId: unknown,
    _worktreePath: unknown,
    dirPath: string
  ): Promise<FileExplorerDirectoryListing> => {
    reads.started.push(dirPath)
    if (dirPath === '/r' && reads.heldRoot) {
      const held = reads.heldRoot
      reads.heldRoot = null
      return held
    }
    return Promise.resolve(listing(dirPath))
  }
}))

import { useAppStore } from '@/store'
import {
  captureFsListeners,
  mountWatchedWorkspace
} from './file-explorer-watched-tree-test-harness'

const initial = useAppStore.getState()
const listeners: ((payload: FsChangedPayload) => void)[] = []

beforeEach(() => {
  vi.useFakeTimers()
  captureFsListeners(listeners)
})
afterEach(() => {
  cleanup()
  reads.started.length = 0
  reads.heldRoot = null
  listeners.length = 0
  vi.useRealTimers()
  useAppStore.setState(initial, true)
})

function listing(dirPath: string): FileExplorerDirectoryListing {
  return {
    entries:
      dirPath === '/r'
        ? Array.from({ length: LISTED_DIRS }, (_, index) => ({
            name: `dir${index}`,
            isDirectory: true,
            isSymlink: false
          }))
        : [{ name: 'a.ts', isDirectory: false, isSymlink: false }],
    operationOwner: { kind: 'local' }
  }
}

/** Work for `batches` separate unlisted-file deletes, all delivered before React renders. */
async function workForUnlistedDeletes(batches: number): Promise<number> {
  const { hook } = mountWatchedWorkspace('/r')
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0)
  })
  for (let index = 0; index < LISTED_DIRS; index++) {
    await act(async () => {
      await hook.result.current.loadDir(`/r/dir${index}`, 0)
    })
  }
  expect(Object.keys(hook.result.current.dirCache)).toHaveLength(LISTED_DIRS + 1)

  counter.normalizations = 0
  act(() => {
    for (let index = 0; index < batches; index++) {
      for (const listener of listeners) {
        listener({
          worktreePath: '/r',
          events: [{ kind: 'delete', absolutePath: `/r/gone${index}.ts` }]
        })
      }
    }
  })
  const work = counter.normalizations
  hook.unmount()
  return work
}

describe('deletes of unlisted paths before a render', () => {
  it('cost the same per batch at N and 2N batches', async () => {
    const perBatchAtN = (await workForUnlistedDeletes(50)) / 50
    const perBatchAt2N = (await workForUnlistedDeletes(100)) / 100
    // Retaining one purge per batch made batch k rescan the cache k times (about 4x at 2N).
    expect(perBatchAt2N / perBatchAtN).toBeLessThanOrEqual(1.1)
    // Each batch still pays its own pass over the listed dirs (linked-folder check, path index).
    expect(perBatchAt2N).toBeLessThanOrEqual(4 * LISTED_DIRS)
  })
})

async function workWhileRootIsHeld(batches: number) {
  const { hook, worktreeId } = mountWatchedWorkspace('/r', ['/r/dir0', '/r/dir1'])
  await act(async () => {
    for (let index = 0; index < LISTED_DIRS; index++) {
      await hook.result.current.loadDir(`/r/dir${index}`, 0)
    }
  })
  reads.started.length = 0

  const root = Promise.withResolvers<FileExplorerDirectoryListing>()
  reads.heldRoot = root.promise
  const emit = (events: FsChangedPayload['events']): void => {
    for (const listener of listeners) {
      listener({ worktreePath: '/r', events })
    }
  }
  act(() => {
    emit([
      { kind: 'update', absolutePath: '/r/dir2', isDirectory: true },
      { kind: 'update', absolutePath: '/r/dir3', isDirectory: true }
    ])
    emit([{ kind: 'overflow', absolutePath: '/r' }])
    vi.advanceTimersByTime(0)
  })
  expect(reads.started).toEqual(['/r'])

  counter.purgeChecks = 0
  act(() => {
    for (let index = 0; index < batches; index++) {
      emit([{ kind: 'delete', absolutePath: `/r/unlisted/gone${index}.ts` }])
    }
  })
  const delivery = counter.purgeChecks
  act(() => {
    emit([
      { kind: 'delete', absolutePath: '/r/dir0' },
      { kind: 'delete', absolutePath: '/r/dir2' }
    ])
  })

  const rootListing = listing('/r')
  rootListing.entries = rootListing.entries.filter(
    (entry) => !['dir0', 'dir2'].includes(entry.name)
  )
  counter.normalizations = 0
  counter.purgeChecks = 0
  await act(async () => root.resolve(rootListing))
  const completion = { purgeChecks: counter.purgeChecks, normalizations: counter.normalizations }
  expect(reads.started).toEqual(['/r', '/r/dir1', '/r/dir3'])
  expect(Object.keys(hook.result.current.dirCache)).toHaveLength(LISTED_DIRS - 1)
  expect([...useAppStore.getState().expandedDirs[worktreeId]]).toEqual(['/r/dir1'])

  await act(async () => {
    emit([
      { kind: 'create', absolutePath: '/r/dir0', isDirectory: true },
      { kind: 'create', absolutePath: '/r/dir2', isDirectory: true }
    ])
    await vi.runAllTimersAsync()
    await hook.result.current.loadDir('/r/dir0', 0)
    await hook.result.current.loadDir('/r/dir2', 0)
  })
  expect(reads.started.slice(-3)).toEqual(['/r', '/r/dir0', '/r/dir2'])
  expect(hook.result.current.loadingDirPaths.size).toBe(0)
  hook.unmount()
  return { delivery, completion }
}

// #49637 reland (STA-18796): irrelevant deletes during a root read once left work for its completion.
it('adds no root completion work as irrelevant deletes double during the scheduled read', async () => {
  const atN = await workWhileRootIsHeld(50)
  const at2N = await workWhileRootIsHeld(100)
  expect(atN.delivery).toBe(2050)
  expect(at2N.delivery).toBe(4100)
  expect([atN.completion.purgeChecks, at2N.completion.purgeChecks]).toEqual([0, 0])
  expect(at2N.completion.normalizations - atN.completion.normalizations).toBe(0)
})
