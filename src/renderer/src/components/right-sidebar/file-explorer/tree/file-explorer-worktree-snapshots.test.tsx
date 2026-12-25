// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type * as DirectoryListingModule from './file-explorer-directory-listing'
import { useAppStore } from '@/store/index'
import {
  createFileExplorerWorktreeSnapshots,
  MAX_WORKTREE_SNAPSHOT_ENTRIES
} from './file-explorer-worktree-snapshots'

vi.mock('./file-explorer-directory-listing', async (importOriginal) => ({
  ...(await importOriginal<typeof DirectoryListingModule>()),
  readFileExplorerDirectory: async (_worktreeId: unknown, _worktreePath: unknown, dir: string) => ({
    entries: [{ name: `${dir.slice(1)}.ts`, isDirectory: false, isSymlink: false }],
    operationOwner: { kind: 'local' }
  })
}))

import { useFileExplorerTree } from './useFileExplorerTree'

const initial = useAppStore.getState()
afterEach(() => {
  cleanup()
  useAppStore.setState(initial, true)
})

describe('file explorer worktree snapshots', () => {
  it('drops the oldest listings past the entry total, but always keeps the newest', () => {
    const snapshots = createFileExplorerWorktreeSnapshots<number>((entries) => entries)
    const half = MAX_WORKTREE_SNAPSHOT_ENTRIES / 2
    snapshots.keep('a', half)
    snapshots.keep('b', half)
    snapshots.keep('b', half)
    expect(snapshots.peek('a')).toBe(half)

    snapshots.keep('c', 1)
    expect([snapshots.peek('a'), snapshots.peek('b')]).toEqual([undefined, half])

    snapshots.keep('huge', MAX_WORKTREE_SNAPSHOT_ENTRIES + 1)
    expect([snapshots.peek('b'), snapshots.peek('c')]).toEqual([undefined, undefined])
    expect(snapshots.peek('huge')).toBe(MAX_WORKTREE_SNAPSHOT_ENTRIES + 1)
  })

  it('paints the saved tree in the switch commit, and only under the folder-link setting it was listed with', async () => {
    const shown = (path: string) =>
      hook.result.current.shownDirCache[path]?.children.map((node) => node.name)
    const hook = renderHook(
      ({ path }) => useFileExplorerTree(path, new Set<string>(), `folder:${path}`),
      { initialProps: { path: '/w0' } }
    )
    const open = async (path: string) => {
      hook.rerender({ path })
      await act(async () => hook.result.current.resetAndLoad())
    }
    for (const path of ['/w0', '/w1', '/w2', '/w3', '/w4', '/w5']) {
      await open(path)
    }

    // No reset yet: this is what the switch itself commits.
    hook.rerender({ path: '/w0' })
    expect(shown('/w0')).toEqual(['w0.ts'])
    expect(hook.result.current.sourceWorkspaceId).toBe('folder:/w0')
    expect(shown('/w5')).toBeUndefined()

    act(() =>
      useAppStore.setState((state) => ({
        settings: { ...state.settings!, followSymlinkedDirectories: true }
      }))
    )
    expect(shown('/w0')).toBeUndefined()
  })
})
