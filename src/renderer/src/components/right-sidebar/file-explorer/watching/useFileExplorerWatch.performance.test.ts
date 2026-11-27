// @vitest-environment happy-dom
// Perf contract for the live Explorer watch (#49637 reland): deletes of paths the tree never listed,
// delivered before React renders, retain nothing and cost the same per batch however many arrive.
import { act, cleanup } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as CrossPlatformPathModule from '../../../../../../shared/file-access/cross-platform-path'
import type * as DirectoryListingModule from '../tree/file-explorer-directory-listing'
import type { FileExplorerDirectoryListing } from '../tree/file-explorer-directory-listing'
import type { FsChangedPayload } from '../../../../../../shared/file-watch/filesystem-change-event'

const LISTED_DIRS = 40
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
  readFileExplorerDirectory: async (
    _worktreeId: unknown,
    _worktreePath: unknown,
    dirPath: string
  ): Promise<FileExplorerDirectoryListing> => ({
    entries:
      dirPath === '/r'
        ? Array.from({ length: LISTED_DIRS }, (_, index) => ({
            name: `dir${index}`,
            isDirectory: true,
            isSymlink: false
          }))
        : [{ name: 'a.ts', isDirectory: false, isSymlink: false }],
    operationOwner: { kind: 'local' }
  })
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
  listeners.length = 0
  vi.useRealTimers()
  useAppStore.setState(initial, true)
})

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
