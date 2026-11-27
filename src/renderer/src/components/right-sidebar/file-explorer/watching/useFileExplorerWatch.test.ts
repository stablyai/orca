// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import type { Dispatch, SetStateAction } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as DirectoryListingModule from '../tree/file-explorer-directory-listing'
import type { FileExplorerDirectoryListing } from '../tree/file-explorer-directory-listing'
import type {
  FsChangedPayload,
  FsChangeEvent
} from '../../../../../../shared/file-watch/filesystem-change-event'

type HeldRead = { dirPath: string; resolve: (listing: FileExplorerDirectoryListing) => void }
const reads = vi.hoisted(() => {
  const state: { pending: HeldRead[] } = { pending: [] }
  return state
})
vi.mock('../tree/file-explorer-directory-listing', async (importOriginal) => ({
  ...(await importOriginal<typeof DirectoryListingModule>()),
  readFileExplorerDirectory: (_worktreeId: unknown, _worktreePath: unknown, dirPath: string) =>
    new Promise<FileExplorerDirectoryListing>((resolve) => reads.pending.push({ dirPath, resolve }))
}))

import { useAppStore } from '@/store'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { getDefaultSettings } from '../../../../../../shared/orca-profiles/constants'
import { useFileExplorerTree } from '../tree/useFileExplorerTree'
import { useFileExplorerWatch } from './useFileExplorerWatch'

const initial = useAppStore.getState()
const NO_EXPANDED = new Set<string>()
const IGNORE_SELECTION: Dispatch<SetStateAction<string | null>> = () => {}
const listeners: ((payload: FsChangedPayload) => void)[] = []

beforeEach(() => {
  vi.useFakeTimers()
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
})

afterEach(() => {
  cleanup()
  reads.pending.length = 0
  listeners.length = 0
  vi.useRealTimers()
  useAppStore.setState(initial, true)
})

/** The Files pane's tree and watch, wired as the pane state wires them. */
function useWatchedTree(worktreeId: string, worktreePath: string) {
  const expanded = useAppStore((s) => s.expandedDirs[worktreeId]) ?? NO_EXPANDED
  const tree = useFileExplorerTree(worktreePath, expanded, worktreeId)
  useFileExplorerWatch({
    worktreePath,
    activeWorktreeId: worktreeId,
    dirCache: tree.dirCache,
    setDirCache: tree.setDirCache,
    expanded,
    setSelectedPath: IGNORE_SELECTION,
    refreshDir: tree.refreshDir,
    refreshTree: tree.refreshTree,
    getCacheOwner: tree.getCacheOwner,
    getLoadSession: tree.getLoadSession,
    hasUnverifiedRestore: tree.hasUnverifiedRestore,
    invalidateDirLoads: tree.invalidateDirLoads,
    subscribeRestoreSettled: tree.subscribeRestoreSettled,
    inlineInput: null,
    dragSourcePath: null,
    isNativeDragOver: false
  })
  return tree
}

let mounts = 0

/** A fresh workspace per mount: kept tree snapshots are module state and must not cross tests. */
function mountWorkspace(worktreePath: string, expanded: string[] = []) {
  const repoId = `R${++mounts}`
  const worktreeId = `${repoId}::${worktreePath}`
  useAppStore.setState({
    repos: [{ id: repoId, path: worktreePath, displayName: 'r', badgeColor: '#000', addedAt: 0 }],
    worktreesByRepo: { [repoId]: [makeWorktree({ id: worktreeId, repoId, path: worktreePath })] },
    activeWorktreeId: worktreeId,
    expandedDirs: { [worktreeId]: new Set(expanded) }
  })
  const hook = renderHook(() => useWatchedTree(worktreeId, worktreePath))
  act(() => hook.result.current.resetAndLoad())
  return { hook, worktreeId }
}

function takeRead(dirPath: string): HeldRead {
  const index = reads.pending.findLastIndex((read) => read.dirPath === dirPath)
  if (index === -1) {
    throw new Error(`no pending read of ${dirPath}`)
  }
  return reads.pending.splice(index, 1)[0]
}

function answer(read: HeldRead, names: string[]): Promise<void> {
  return act(async () =>
    read.resolve({
      entries: names.map((name) => ({ name, isDirectory: !name.includes('.'), isSymlink: false })),
      operationOwner: { kind: 'local' }
    })
  )
}

async function emit(worktreePath: string, events: FsChangeEvent[]): Promise<void> {
  await act(async () => {
    for (const listener of listeners) {
      listener({ worktreePath, events })
    }
    await vi.advanceTimersByTimeAsync(0)
  })
}

const names = (hook: { result: { current: ReturnType<typeof useWatchedTree> } }, dir: string) =>
  hook.result.current.dirCache[dir]?.children.map((node) => node.name)

/** Lists `/r/d/sub` under expanded `/r/d`, then starts reads of both that stay held. */
async function listNestedFolderWithReadsHeld() {
  const { hook, worktreeId } = mountWorkspace('/r', ['/r/d', '/r/d/sub'])
  await answer(takeRead('/r'), ['d'])
  act(() => {
    void hook.result.current.loadDir('/r/d', 0)
  })
  await answer(takeRead('/r/d'), ['sub'])
  act(() => {
    void hook.result.current.loadDir('/r/d/sub', 1)
  })
  await answer(takeRead('/r/d/sub'), ['old.ts'])
  act(() => {
    void hook.result.current.refreshDir('/r/d')
    void hook.result.current.refreshDir('/r/d/sub')
  })
  return { hook, worktreeId, heldDir: takeRead('/r/d'), heldSub: takeRead('/r/d/sub') }
}

describe('a folder deleted and recreated in one watch batch', () => {
  it('rereads the new folder and its expanded children, and drops the old reads', async () => {
    const { hook, worktreeId, heldDir, heldSub } = await listNestedFolderWithReadsHeld()

    await emit('/r', [
      { kind: 'delete', absolutePath: '/r/d' },
      { kind: 'create', absolutePath: '/r/d', isDirectory: true }
    ])
    await answer(takeRead('/r'), ['d'])
    await answer(takeRead('/r/d/sub'), ['new.ts'])
    await answer(takeRead('/r/d'), ['sub'])
    await answer(heldSub, ['stale.ts'])
    await answer(heldDir, ['gone'])

    expect(names(hook, '/r/d')).toEqual(['sub'])
    expect(names(hook, '/r/d/sub')).toEqual(['new.ts'])
    expect([...useAppStore.getState().expandedDirs[worktreeId]]).toEqual(['/r/d', '/r/d/sub'])
    expect(hook.result.current.loadingDirPaths.size).toBe(0)
    expect(reads.pending).toEqual([])
  })

  it('purges a folder created and then deleted, and drops the old reads', async () => {
    const { hook, worktreeId, heldDir, heldSub } = await listNestedFolderWithReadsHeld()

    await emit('/r', [
      { kind: 'create', absolutePath: '/r/d', isDirectory: true },
      { kind: 'delete', absolutePath: '/r/d' }
    ])
    await answer(takeRead('/r'), [])
    await answer(heldSub, ['stale.ts'])
    await answer(heldDir, ['gone'])

    expect(names(hook, '/r/d')).toBeUndefined()
    expect(names(hook, '/r/d/sub')).toBeUndefined()
    expect([...useAppStore.getState().expandedDirs[worktreeId]]).toEqual([])
    expect(hook.result.current.loadingDirPaths.size).toBe(0)
    expect(reads.pending).toEqual([])
  })

  it('rereads an explicitly recreated expanded child', async () => {
    const { hook, heldDir, heldSub } = await listNestedFolderWithReadsHeld()

    await emit('/r', [
      { kind: 'delete', absolutePath: '/r/d' },
      { kind: 'create', absolutePath: '/r/d', isDirectory: true },
      { kind: 'create', absolutePath: '/r/d/sub', isDirectory: true }
    ])
    await answer(takeRead('/r'), ['d'])
    await answer(takeRead('/r/d'), ['sub'])
    await answer(takeRead('/r/d/sub'), ['new.ts'])
    await answer(heldSub, ['stale.ts'])
    await answer(heldDir, ['gone'])

    expect(names(hook, '/r/d/sub')).toEqual(['new.ts'])
    expect(reads.pending).toEqual([])
  })

  it('selects an unexpanded folder by its outstanding first read, before its entry renders', async () => {
    const { hook } = mountWorkspace('C:\\Repo')
    await answer(takeRead('C:\\Repo'), ['Src'])

    await act(async () => {
      void hook.result.current.loadDir('C:\\Repo\\Src', 0)
      for (const listener of listeners) {
        listener({
          worktreePath: 'c:\\repo',
          events: [
            { kind: 'delete', absolutePath: 'c:\\repo\\src' },
            { kind: 'create', absolutePath: 'c:\\repo\\SRC', isDirectory: true }
          ]
        })
      }
      await vi.advanceTimersByTimeAsync(0)
    })
    const replacementRead = takeRead('C:\\Repo\\Src')
    const firstRead = takeRead('C:\\Repo\\Src')
    await answer(takeRead('C:\\Repo'), ['Src'])
    await answer(replacementRead, ['new.ts'])
    await answer(firstRead, ['old.ts'])

    expect(names(hook, 'C:\\Repo\\Src')).toEqual(['new.ts'])
    expect(hook.result.current.loadingDirPaths.size).toBe(0)
    expect(reads.pending).toEqual([])
  })

  it('evicts a collapsed child of the recreated folder without rereading it', async () => {
    const { hook } = mountWorkspace('/r', ['/r/d'])
    await answer(takeRead('/r'), ['d'])
    act(() => {
      void hook.result.current.loadDir('/r/d', 0)
    })
    await answer(takeRead('/r/d'), ['sub'])
    act(() => {
      void hook.result.current.loadDir('/r/d/sub', 1)
    })
    await answer(takeRead('/r/d/sub'), ['old.ts'])
    act(() => {
      void hook.result.current.refreshDir('/r/d/sub')
    })
    const heldCollapsed = takeRead('/r/d/sub')

    await emit('/r', [
      { kind: 'delete', absolutePath: '/r/d' },
      { kind: 'create', absolutePath: '/r/d', isDirectory: true }
    ])
    await answer(takeRead('/r'), ['d'])
    await answer(takeRead('/r/d'), ['sub'])
    expect(reads.pending).toEqual([])
    await answer(heldCollapsed, ['stale.ts'])

    expect(names(hook, '/r/d/sub')).toBeUndefined()
    expect(reads.pending).toEqual([])
  })
})

describe('the batch’s final structure decides every scheduled read', () => {
  const expectGone = (
    hook: { result: { current: ReturnType<typeof useWatchedTree> } },
    worktreeId: string,
    dirs: string[]
  ): void => {
    for (const dir of dirs) {
      expect(hook.result.current.dirCache[dir]).toBeUndefined()
      expect(useAppStore.getState().expandedDirs[worktreeId].has(dir)).toBe(false)
    }
    expect(hook.result.current.loadingDirPaths.size).toBe(0)
    expect(reads.pending).toEqual([])
  }

  it('does not reread a folder deleted, recreated and deleted again under other casing', async () => {
    const { hook, worktreeId } = mountWorkspace('C:\\Repo', ['C:\\Repo\\Src'])
    await answer(takeRead('C:\\Repo'), ['Src'])
    act(() => {
      void hook.result.current.loadDir('C:\\Repo\\Src', 0)
    })
    await answer(takeRead('C:\\Repo\\Src'), ['a.ts'])
    act(() => {
      void hook.result.current.refreshDir('C:\\Repo\\Src')
    })
    const held = takeRead('C:\\Repo\\Src')

    await emit('c:\\repo', [
      { kind: 'delete', absolutePath: 'c:\\repo\\src' },
      { kind: 'create', absolutePath: 'c:\\repo\\SRC', isDirectory: true },
      { kind: 'delete', absolutePath: 'c:\\repo\\SRC' }
    ])
    await answer(takeRead('C:\\Repo'), [])
    await answer(held, ['a.ts'])

    expectGone(hook, worktreeId, ['C:\\Repo\\Src'])
  })

  it('rereads a recreated parent but not its child deleted afterwards', async () => {
    const { hook, worktreeId, heldDir, heldSub } = await listNestedFolderWithReadsHeld()

    await emit('/r', [
      { kind: 'delete', absolutePath: '/r/d' },
      { kind: 'create', absolutePath: '/r/d', isDirectory: true },
      { kind: 'delete', absolutePath: '/r/d/sub' }
    ])
    await answer(takeRead('/r'), ['d'])
    await answer(takeRead('/r/d'), ['x.ts'])
    await answer(heldSub, ['stale.ts'])
    await answer(heldDir, ['gone'])

    expect(names(hook, '/r/d')).toEqual(['x.ts'])
    expectGone(hook, worktreeId, ['/r/d/sub'])
  })

  it('rereads neither folder when the parent is deleted after the child was recreated', async () => {
    const { hook, worktreeId, heldDir, heldSub } = await listNestedFolderWithReadsHeld()

    await emit('/r', [
      { kind: 'delete', absolutePath: '/r/d' },
      { kind: 'create', absolutePath: '/r/d', isDirectory: true },
      { kind: 'create', absolutePath: '/r/d/sub', isDirectory: true },
      { kind: 'delete', absolutePath: '/r/d' }
    ])
    await answer(takeRead('/r'), [])
    await answer(heldSub, ['stale.ts'])
    await answer(heldDir, ['gone'])

    expectGone(hook, worktreeId, ['/r/d', '/r/d/sub'])
  })

  it('does not treat a purged path as outstanding when a later batch recreates it', async () => {
    const { hook } = mountWorkspace('/r')
    await answer(takeRead('/r'), ['d'])
    act(() => {
      void hook.result.current.loadDir('/r/d', 0)
    })
    await answer(takeRead('/r/d'), ['a.ts'])
    act(() => {
      void hook.result.current.refreshDir('/r/d')
    })
    const oldCompletion = takeRead('/r/d')

    await emit('/r', [{ kind: 'delete', absolutePath: '/r/d' }])
    await answer(takeRead('/r'), [])
    // The path now names a file; nothing about it is an outstanding directory read.
    await emit('/r', [
      { kind: 'delete', absolutePath: '/r/d' },
      { kind: 'create', absolutePath: '/r/d' }
    ])
    await answer(takeRead('/r'), ['d.ts'])
    expect(reads.pending).toEqual([])
    await answer(oldCompletion, ['a.ts'])

    expect(hook.result.current.dirCache['/r/d']).toBeUndefined()
    expect(reads.pending).toEqual([])
  })
})

describe('coverage debt', () => {
  it('verifies a newer restore that settles while an older session’s debt refresh is in flight', async () => {
    const setFollowSymlinks = (followSymlinkedDirectories: boolean): void =>
      useAppStore.setState({
        settings: { ...getDefaultSettings('/home/u'), followSymlinkedDirectories }
      })
    setFollowSymlinks(false)
    const { hook } = mountWorkspace('/r')
    await answer(takeRead('/r'), ['a.ts'])
    // Keep a tree listed under each folder-link policy, so each flip back restores a snapshot.
    act(() => setFollowSymlinks(true))
    act(() => hook.result.current.resetAndLoad())
    await answer(takeRead('/r'), ['a.ts'])

    const supersedeRestore = async (): Promise<void> => {
      const restoreRead = takeRead('/r')
      act(() => {
        void hook.result.current.refreshDir('/r')
      })
      await answer(takeRead('/r'), ['a.ts'])
      await answer(restoreRead, ['a.ts'])
    }

    act(() => setFollowSymlinks(false))
    act(() => hook.result.current.resetAndLoad())
    await supersedeRestore()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })
    const olderSessionWave = takeRead('/r')

    act(() => setFollowSymlinks(true))
    act(() => hook.result.current.resetAndLoad())
    await supersedeRestore()
    expect(hook.result.current.hasUnverifiedRestore()).toBe(true)

    await answer(olderSessionWave, ['a.ts'])
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })
    await answer(takeRead('/r'), ['a.ts'])

    expect(hook.result.current.hasUnverifiedRestore()).toBe(false)
    expect(reads.pending).toEqual([])
  })

  it('runs a follow-up wave for debt recorded while a debt refresh was in flight', async () => {
    const setFollowSymlinks = (followSymlinkedDirectories: boolean): void =>
      useAppStore.setState({
        settings: { ...getDefaultSettings('/home/u'), followSymlinkedDirectories }
      })
    const missChangeWhileFlipped = async (path: string): Promise<void> => {
      act(() => setFollowSymlinks(true))
      await emit('/r', [{ kind: 'create', absolutePath: path }])
      await act(async () => {
        setFollowSymlinks(false)
        await vi.advanceTimersByTimeAsync(0)
      })
    }
    setFollowSymlinks(false)
    const { hook } = mountWorkspace('/r')
    await answer(takeRead('/r'), ['a.ts'])

    await missChangeWhileFlipped('/r/b.ts')
    const wave1 = takeRead('/r')
    await missChangeWhileFlipped('/r/c.ts')
    expect(reads.pending).toEqual([])

    await answer(wave1, ['a.ts', 'b.ts'])
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })
    await answer(takeRead('/r'), ['a.ts', 'b.ts', 'c.ts'])

    expect(names(hook, '/r')).toEqual(['a.ts', 'b.ts', 'c.ts'])
    expect(reads.pending).toEqual([])
  })
})
