// @vitest-environment happy-dom
// Perf contract for the Files search reland (#49637): the tree keeps applying watch events while a
// search covers it, and a burst in one listed folder costs one read of that folder.
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as DirectoryListingModule from '../tree/file-explorer-directory-listing'
import type { FileExplorerDirectoryListing } from '../tree/file-explorer-directory-listing'
import type { FsChangedPayload } from '../../../../../../shared/file-watch/filesystem-change-event'

const reads = vi.hoisted(() => {
  const state: { paths: string[] } = { paths: [] }
  return state
})
vi.mock('../tree/file-explorer-directory-listing', async (importOriginal) => ({
  ...(await importOriginal<typeof DirectoryListingModule>()),
  readFileExplorerDirectory: async (
    _worktreeId: unknown,
    _worktreePath: unknown,
    dirPath: string
  ): Promise<FileExplorerDirectoryListing> => {
    reads.paths.push(dirPath)
    const names = dirPath === '/repo' ? ['src'] : ['a.ts']
    return {
      entries: names.map((name) => ({ name, isDirectory: !name.includes('.'), isSymlink: false })),
      operationOwner: { kind: 'local' }
    }
  }
}))

import { useAppStore } from '@/store'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { ConfirmationDialogProvider } from '@/components/dismiss/confirmation/confirmation-dialog'
import { TooltipProvider } from '@/components/ui/tooltip'
import FileExplorer from './FileExplorer'

const WORKTREE_ID = 'R1::/repo'
const initial = useAppStore.getState()
const listeners: ((payload: FsChangedPayload) => void)[] = []

beforeEach(() => {
  vi.useFakeTimers()
  reads.paths.length = 0
  listeners.length = 0
  Object.assign(window, {
    api: {
      ...window.api,
      fs: {
        ...window.api?.fs,
        onFsChanged: (listener: (payload: FsChangedPayload) => void) => {
          listeners.push(listener)
          return () => listeners.splice(listeners.indexOf(listener), 1)
        }
      }
    }
  })
  useAppStore.setState({
    repos: [{ id: 'R1', path: '/repo', displayName: 'repo', badgeColor: '#000', addedAt: 0 }],
    worktreesByRepo: { R1: [makeWorktree({ id: WORKTREE_ID, repoId: 'R1', path: '/repo' })] },
    activeWorktreeId: WORKTREE_ID,
    rightSidebarOpen: true,
    rightSidebarTab: 'explorer',
    rightSidebarExplorerView: 'files',
    expandedDirs: { [WORKTREE_ID]: new Set(['/repo/src']) }
  })
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  useAppStore.setState(initial, true)
})

async function settle(): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(100)
  })
}

describe('Files tree during a search', () => {
  it('reads a changed folder once for a burst and not at all for a known file update', async () => {
    render(
      <TooltipProvider>
        <ConfirmationDialogProvider>
          <FileExplorer />
        </ConfirmationDialogProvider>
      </TooltipProvider>
    )
    await settle()
    expect(reads.paths).toEqual(['/repo', '/repo/src'])

    act(() => useAppStore.getState().updateFileSearchState(WORKTREE_ID, { active: true }))
    await settle()
    reads.paths.length = 0

    const emit = async (events: FsChangedPayload['events']): Promise<string[]> => {
      reads.paths.length = 0
      act(() => {
        for (const listener of listeners) {
          listener({ worktreePath: '/repo', events })
        }
      })
      await settle()
      return [...reads.paths]
    }

    expect(
      await emit([
        { kind: 'create', absolutePath: '/repo/src/b.ts' },
        { kind: 'create', absolutePath: '/repo/src/c.ts' },
        { kind: 'create', absolutePath: '/repo/src/d.ts' }
      ])
    ).toEqual(['/repo/src'])
    // Alone in its own interval, so a coalesced folder read cannot hide an update-driven one.
    expect(await emit([{ kind: 'update', absolutePath: '/repo/src/a.ts' }])).toEqual([])
  })
})
