// @vitest-environment happy-dom
import { act, cleanup } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as DirectoryListingModule from '../tree/file-explorer-directory-listing'
import type { FileExplorerDirectoryListing } from '../tree/file-explorer-directory-listing'
import type {
  FsChangedPayload,
  FsChangeEvent
} from '../../../../../../shared/file-watch/filesystem-change-event'

type HeldRead = { dirPath: string; resolve: (listing: FileExplorerDirectoryListing) => void }
const reads = vi.hoisted(() => {
  const state: { pending: HeldRead[]; started: string[] } = { pending: [], started: [] }
  return state
})
vi.mock('../tree/file-explorer-directory-listing', async (importOriginal) => ({
  ...(await importOriginal<typeof DirectoryListingModule>()),
  readFileExplorerDirectory: (_worktreeId: unknown, _worktreePath: unknown, dirPath: string) => {
    reads.started.push(dirPath)
    return new Promise<FileExplorerDirectoryListing>((resolve) =>
      reads.pending.push({ dirPath, resolve })
    )
  }
}))

import { useAppStore } from '@/store'
import { getDefaultSettings } from '../../../../../../shared/orca-profiles/constants'
import {
  captureFsListeners,
  mountWatchedWorkspace,
  type useWatchedTree
} from './file-explorer-watched-tree-test-harness'

const initial = useAppStore.getState()
const listeners: ((payload: FsChangedPayload) => void)[] = []

beforeEach(() => {
  vi.useFakeTimers()
  captureFsListeners(listeners)
})

afterEach(() => {
  cleanup()
  reads.pending.length = 0
  reads.started.length = 0
  listeners.length = 0
  vi.useRealTimers()
  useAppStore.setState(initial, true)
})

const mountWorkspace = mountWatchedWorkspace

function takeRead(dirPath: string): HeldRead {
  const index = reads.pending.findLastIndex((read) => read.dirPath === dirPath)
  if (index === -1) {
    throw new Error(`no pending read of ${dirPath}`)
  }
  return reads.pending.splice(index, 1)[0]
}

type ListedEntry = { name: string; isDirectory: boolean; isSymlink: false }

/** A bare name lists as a folder unless it has an extension; pass an entry to type it explicitly. */
function answer(read: HeldRead, names: (string | ListedEntry)[]): Promise<void> {
  return act(async () =>
    read.resolve({
      entries: names.map((name) =>
        typeof name === 'string'
          ? { name, isDirectory: !name.includes('.'), isSymlink: false }
          : name
      ),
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
  it('rereads the new folder, collapses children the batch did not recreate, and drops old reads', async () => {
    const { hook, worktreeId, heldDir, heldSub } = await listNestedFolderWithReadsHeld()

    await emit('/r', [
      { kind: 'delete', absolutePath: '/r/d' },
      { kind: 'create', absolutePath: '/r/d', isDirectory: true }
    ])
    await answer(takeRead('/r'), ['d'])
    await answer(takeRead('/r/d'), ['sub'])
    await answer(heldSub, ['stale.ts'])
    await answer(heldDir, ['gone'])

    expect(names(hook, '/r/d')).toEqual(['sub'])
    expect(names(hook, '/r/d/sub')).toBeUndefined()
    expect([...useAppStore.getState().expandedDirs[worktreeId]]).toEqual(['/r/d'])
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
    await answer(takeRead('/r'), [{ name: 'd', isDirectory: false, isSymlink: false }])
    expect(reads.pending).toEqual([])
    await answer(oldCompletion, ['a.ts'])

    expect(hook.result.current.dirCache['/r/d']).toBeUndefined()
    expect(reads.pending).toEqual([])
  })
})

/** Delivers batches back to back, before the scheduler's next tick. */
async function emitInOneTurn(worktreePath: string, batches: FsChangeEvent[][]): Promise<void> {
  await act(async () => {
    for (const events of batches) {
      for (const listener of listeners) {
        listener({ worktreePath, events })
      }
    }
    await vi.advanceTimersByTimeAsync(0)
  })
}

/** Lists `/r` with folders `d` and `e`, both cached and collapsed. */
async function listTwoCollapsedFolders() {
  const mounted = mountWorkspace('/r')
  const { hook } = mounted
  await answer(takeRead('/r'), ['d', 'e'])
  for (const dir of ['/r/d', '/r/e']) {
    act(() => {
      void hook.result.current.loadDir(dir, 0)
    })
    await answer(takeRead(dir), ['a.ts'])
  }
  reads.started.length = 0
  return mounted
}

describe('reads queued for a folder that a later batch deletes', () => {
  it('drops a queued read before it starts, and still refreshes a surviving neighbor', async () => {
    const { hook, worktreeId } = await listTwoCollapsedFolders()

    await emitInOneTurn('/r', [
      [
        { kind: 'create', absolutePath: '/r/d/x.ts' },
        { kind: 'create', absolutePath: '/r/e/y.ts' }
      ],
      [{ kind: 'delete', absolutePath: '/r/d' }]
    ])
    await answer(takeRead('/r'), ['e'])
    await answer(takeRead('/r/e'), ['a.ts', 'y.ts'])

    expect(reads.started).not.toContain('/r/d')
    expect(hook.result.current.dirCache['/r/d']).toBeUndefined()
    expect(names(hook, '/r/e')).toEqual(['a.ts', 'y.ts'])
    expect(useAppStore.getState().expandedDirs[worktreeId].size).toBe(0)
    expect(hook.result.current.loadingDirPaths.size).toBe(0)
    expect(reads.pending).toEqual([])
  })

  it('drops a read drained into a running wave, waiting behind its full refresh', async () => {
    const { hook } = await listTwoCollapsedFolders()

    await emitInOneTurn('/r', [
      [
        { kind: 'create', absolutePath: '/r/d/x.ts' },
        { kind: 'create', absolutePath: '/r/e/y.ts' }
      ],
      [{ kind: 'overflow', absolutePath: '/r' }]
    ])
    const fullRefreshRoot = takeRead('/r')
    await emit('/r', [{ kind: 'delete', absolutePath: '/r/d' }])
    await answer(fullRefreshRoot, ['e'])
    await answer(takeRead('/r/e'), ['a.ts', 'y.ts'])
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })
    await answer(takeRead('/r'), ['e'])

    expect(reads.started).not.toContain('/r/d')
    expect(hook.result.current.dirCache['/r/d']).toBeUndefined()
    expect(names(hook, '/r/e')).toEqual(['a.ts', 'y.ts'])
    expect(hook.result.current.loadingDirPaths.size).toBe(0)
    expect(reads.pending).toEqual([])
  })
})

/** Lists expanded `/r/p` with collapsed child `c` cached, and holds a read of `c`. */
async function listReplacedFolderWithCollapsedChild() {
  const mounted = mountWorkspace('/r', ['/r/p'])
  const { hook } = mounted
  await answer(takeRead('/r'), ['p'])
  act(() => {
    void hook.result.current.loadDir('/r/p', 0)
  })
  await answer(takeRead('/r/p'), ['c'])
  act(() => {
    void hook.result.current.loadDir('/r/p/c', 1)
  })
  await answer(takeRead('/r/p/c'), ['f.ts'])
  act(() => {
    void hook.result.current.refreshDir('/r/p/c')
  })
  const heldChild = takeRead('/r/p/c')
  reads.started.length = 0
  return { ...mounted, heldChild }
}

describe('a collapsed child of a replaced folder', () => {
  const expectNeverReadThenExpandable = async (
    hook: { result: { current: ReturnType<typeof useWatchedTree> } },
    heldChild: HeldRead
  ): Promise<void> => {
    await answer(takeRead('/r'), ['p'])
    await answer(takeRead('/r/p'), ['c'])
    await answer(heldChild, ['stale.ts'])
    expect(reads.started).not.toContain('/r/p/c')
    expect(hook.result.current.dirCache['/r/p/c']).toBeUndefined()
    expect(reads.pending).toEqual([])

    // An ordinary expand later lists it, since no error entry blocks it.
    act(() => {
      void hook.result.current.loadDir('/r/p/c', 1)
    })
    await answer(takeRead('/r/p/c'), ['new.ts'])
    expect(names(hook, '/r/p/c')).toEqual(['new.ts'])
  }

  it('is not reread after its own delete when the parent is then replaced', async () => {
    const { hook, heldChild } = await listReplacedFolderWithCollapsedChild()
    await emit('/r', [
      { kind: 'delete', absolutePath: '/r/p/c' },
      { kind: 'delete', absolutePath: '/r/p' },
      { kind: 'create', absolutePath: '/r/p', isDirectory: true }
    ])
    await expectNeverReadThenExpandable(hook, heldChild)
  })

  it('is not refreshed as the parent of a deleted file when its parent is replaced', async () => {
    const { hook, heldChild } = await listReplacedFolderWithCollapsedChild()
    await emit('/r', [
      { kind: 'delete', absolutePath: '/r/p/c/f.ts' },
      { kind: 'delete', absolutePath: '/r/p' },
      { kind: 'create', absolutePath: '/r/p', isDirectory: true }
    ])
    await expectNeverReadThenExpandable(hook, heldChild)
  })

  it('is not read when the deletes and the parent create arrive in separate batches', async () => {
    const { hook, heldChild } = await listReplacedFolderWithCollapsedChild()
    await emitInOneTurn('/r', [
      [
        { kind: 'delete', absolutePath: '/r/p/c/f.ts' },
        { kind: 'delete', absolutePath: '/r/p' }
      ],
      [{ kind: 'create', absolutePath: '/r/p', isDirectory: true }]
    ])
    await answer(takeRead('/r'), ['p'])
    await answer(heldChild, ['stale.ts'])
    expect(reads.started).not.toContain('/r/p/c')
    expect(hook.result.current.dirCache['/r/p/c']).toBeUndefined()
    expect(reads.pending).toEqual([])
  })
})

describe('siblings absent from a replaced folder', () => {
  it('lose their expansion and are not read by a later full refresh', async () => {
    const { hook, worktreeId } = mountWorkspace('/r', ['/r/p', '/r/p/a', '/r/p/b'])
    await answer(takeRead('/r'), ['p'])
    for (const [dir, depth] of [
      ['/r/p', 0],
      ['/r/p/a', 1],
      ['/r/p/b', 1]
    ] as const) {
      act(() => {
        void hook.result.current.loadDir(dir, depth)
      })
      await answer(takeRead(dir), dir === '/r/p' ? ['a', 'b'] : ['old.ts'])
    }
    reads.started.length = 0

    await emit('/r', [
      { kind: 'delete', absolutePath: '/r/p' },
      { kind: 'create', absolutePath: '/r/p/a', isDirectory: true }
    ])
    await answer(takeRead('/r'), ['p'])
    await answer(takeRead('/r/p'), ['a'])
    await answer(takeRead('/r/p/a'), ['new.ts'])
    await emit('/r', [{ kind: 'overflow', absolutePath: '/r' }])
    await answer(takeRead('/r'), ['p'])
    await answer(takeRead('/r/p'), ['a'])
    await answer(takeRead('/r/p/a'), ['new.ts'])

    expect(reads.started).not.toContain('/r/p/b')
    expect([...useAppStore.getState().expandedDirs[worktreeId]]).toEqual(['/r/p', '/r/p/a'])
    expect(hook.result.current.dirCache['/r/p/b']).toBeUndefined()
    expect(names(hook, '/r/p/a')).toEqual(['new.ts'])
    expect(reads.pending).toEqual([])
  })
})

describe('a rename onto a folder', () => {
  it('replaces a destination whose first read is still outstanding, under other casing', async () => {
    const { hook } = mountWorkspace('C:\\Repo')
    await answer(takeRead('C:\\Repo'), ['a', 'b'])

    await act(async () => {
      void hook.result.current.loadDir('C:\\Repo\\b', 0)
      for (const listener of listeners) {
        listener({
          worktreePath: 'c:\\repo',
          events: [{ kind: 'rename', absolutePath: 'c:\\repo\\B', oldAbsolutePath: 'c:\\repo\\a' }]
        })
      }
      await vi.advanceTimersByTimeAsync(0)
    })
    const replacementRead = takeRead('C:\\Repo\\b')
    const firstRead = takeRead('C:\\Repo\\b')
    await answer(takeRead('C:\\Repo'), ['b'])
    await answer(replacementRead, ['moved.ts'])
    await answer(firstRead, ['old.ts'])

    expect(names(hook, 'C:\\Repo\\b')).toEqual(['moved.ts'])
    expect(reads.pending).toEqual([])
  })

  it('rereads a listed destination, and drops an outstanding read of a renamed-away source', async () => {
    const { hook } = await listTwoCollapsedFolders()
    act(() => {
      void hook.result.current.refreshDir('/r/d')
    })
    const heldSource = takeRead('/r/d')

    await emit('/r', [{ kind: 'rename', absolutePath: '/r/e', oldAbsolutePath: '/r/d' }])
    await answer(takeRead('/r'), ['e'])
    await answer(takeRead('/r/e'), ['moved.ts'])
    await answer(heldSource, ['gone.ts'])

    expect(names(hook, '/r/e')).toEqual(['moved.ts'])
    expect(hook.result.current.dirCache['/r/d']).toBeUndefined()
    expect(reads.pending).toEqual([])
  })
})

/** Lists `/r` with `d` and `e` expanded and cached. */
async function listTwoExpandedFolders() {
  const mounted = mountWorkspace('/r', ['/r/d', '/r/e'])
  const { hook } = mounted
  await answer(takeRead('/r'), ['d', 'e'])
  for (const dir of ['/r/d', '/r/e']) {
    act(() => {
      void hook.result.current.loadDir(dir, 0)
    })
    await answer(takeRead(dir), ['a.ts'])
  }
  reads.started.length = 0
  return mounted
}

describe('a full refresh whose root read is pending', () => {
  it('does not read an expanded folder deleted while the root was read', async () => {
    const { hook, worktreeId } = await listTwoExpandedFolders()
    await emit('/r', [{ kind: 'overflow', absolutePath: '/r' }])
    const heldRoot = takeRead('/r')

    await emit('/r', [{ kind: 'delete', absolutePath: '/r/d' }])
    await answer(heldRoot, ['e'])
    await answer(takeRead('/r/e'), ['a.ts', 'b.ts'])
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })
    await answer(takeRead('/r'), ['e'])

    expect(reads.started).not.toContain('/r/d')
    expect(hook.result.current.dirCache['/r/d']).toBeUndefined()
    expect([...useAppStore.getState().expandedDirs[worktreeId]]).toEqual(['/r/e'])
    expect(names(hook, '/r/e')).toEqual(['a.ts', 'b.ts'])
    expect(hook.result.current.loadingDirPaths.size).toBe(0)
    expect(reads.pending).toEqual([])
  })

  it('reads a folder replaced while the root was read once, through its replacement read', async () => {
    const { hook } = await listTwoExpandedFolders()
    await emit('/r', [{ kind: 'overflow', absolutePath: '/r' }])
    const heldRoot = takeRead('/r')

    await emit('/r', [
      { kind: 'delete', absolutePath: '/r/d' },
      { kind: 'create', absolutePath: '/r/d', isDirectory: true }
    ])
    await answer(heldRoot, ['d', 'e'])
    await answer(takeRead('/r/e'), ['a.ts'])
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })
    await answer(takeRead('/r/d'), ['new.ts'])
    await answer(takeRead('/r'), ['d', 'e'])

    expect(reads.started.filter((dir) => dir === '/r/d')).toEqual(['/r/d'])
    expect(names(hook, '/r/d')).toEqual(['new.ts'])
    expect(hook.result.current.loadingDirPaths.size).toBe(0)
    expect(reads.pending).toEqual([])
  })
})

/**
 * Delivers batches and fires the scheduler in one synchronous turn, so the full refresh starts
 * before React publishes the purged expansion (a render normally lands first, via a microtask).
 */
function emitAndStartRefreshBeforeRender(worktreePath: string, batches: FsChangeEvent[][]): void {
  act(() => {
    for (const events of batches) {
      for (const listener of listeners) {
        listener({ worktreePath, events })
      }
    }
    vi.advanceTimersByTime(0)
  })
}

describe('a delete delivered before a queued full refresh starts', () => {
  const expectDeletedSkipped = async (hook: {
    result: { current: ReturnType<typeof useWatchedTree> }
  }): Promise<void> => {
    await answer(takeRead('/r'), ['e'])
    await answer(takeRead('/r/e'), ['a.ts', 'b.ts'])
    expect(reads.started).not.toContain('/r/d')
    expect(hook.result.current.dirCache['/r/d']).toBeUndefined()
    expect(names(hook, '/r/e')).toEqual(['a.ts', 'b.ts'])
    expect(reads.pending).toEqual([])

    await emit('/r', [{ kind: 'create', absolutePath: '/r/d', isDirectory: true }])
    await answer(takeRead('/r'), ['d', 'e'])
    act(() => {
      void hook.result.current.loadDir('/r/d', 0)
    })
    await answer(takeRead('/r/d'), ['new.ts'])
    expect(names(hook, '/r/d')).toEqual(['new.ts'])
  }

  it('skips the deleted sibling when the overflow arrives first', async () => {
    const { hook } = await listTwoExpandedFolders()
    emitAndStartRefreshBeforeRender('/r', [
      [{ kind: 'overflow', absolutePath: '/r' }],
      [{ kind: 'delete', absolutePath: '/r/d' }]
    ])
    await expectDeletedSkipped(hook)
  })

  it('skips the deleted sibling when the delete arrives first', async () => {
    const { hook } = await listTwoExpandedFolders()
    emitAndStartRefreshBeforeRender('/r', [
      [{ kind: 'delete', absolutePath: '/r/d' }],
      [{ kind: 'overflow', absolutePath: '/r' }]
    ])
    await expectDeletedSkipped(hook)
  })

  it('skips the deleted sibling when one payload deletes it before its overflow', async () => {
    const { hook } = await listTwoExpandedFolders()
    emitAndStartRefreshBeforeRender('/r', [
      [
        { kind: 'delete', absolutePath: '/r/d' },
        { kind: 'overflow', absolutePath: '/r' }
      ]
    ])
    await expectDeletedSkipped(hook)
  })
})

/** Lists `/r/p` with its collapsed child `c` cached. */
async function listCollapsedChildOfFolder() {
  const mounted = mountWorkspace('/r')
  const { hook } = mounted
  await answer(takeRead('/r'), ['p'])
  act(() => {
    void hook.result.current.loadDir('/r/p', 0)
  })
  await answer(takeRead('/r/p'), ['c'])
  act(() => {
    void hook.result.current.loadDir('/r/p/c', 1)
  })
  await answer(takeRead('/r/p/c'), ['f.ts'])
  reads.started.length = 0
  return mounted
}

describe('successive batches before the cache renders', () => {
  const expectChildNeverRead = (hook: {
    result: { current: ReturnType<typeof useWatchedTree> }
  }) => {
    expect(reads.started).not.toContain('/r/p/c')
    expect(hook.result.current.dirCache['/r/p/c']).toBeUndefined()
    expect(hook.result.current.loadingDirPaths.size).toBe(0)
    expect(reads.pending).toEqual([])
  }

  it('does not read a child the first batch purged when the second names a file in it', async () => {
    const { hook } = await listCollapsedChildOfFolder()
    await emitInOneTurn('/r', [
      [{ kind: 'delete', absolutePath: '/r/p' }],
      [{ kind: 'delete', absolutePath: '/r/p/c/f.ts' }]
    ])
    await answer(takeRead('/r'), [])
    expectChildNeverRead(hook)
  })

  it('does not read the child when the file delete comes first', async () => {
    const { hook } = await listCollapsedChildOfFolder()
    await emitInOneTurn('/r', [
      [{ kind: 'delete', absolutePath: '/r/p/c/f.ts' }],
      [{ kind: 'delete', absolutePath: '/r/p' }]
    ])
    await answer(takeRead('/r'), [])
    expectChildNeverRead(hook)
  })

  it('does not read the child when the cache renders between the batches', async () => {
    const { hook } = await listCollapsedChildOfFolder()
    await emit('/r', [{ kind: 'delete', absolutePath: '/r/p' }])
    await emit('/r', [{ kind: 'delete', absolutePath: '/r/p/c/f.ts' }])
    await answer(takeRead('/r'), [])
    expectChildNeverRead(hook)
  })

  it('lists a genuinely recreated folder on its next ordinary expand', async () => {
    const { hook } = await listCollapsedChildOfFolder()
    await emitInOneTurn('/r', [
      [{ kind: 'delete', absolutePath: '/r/p' }],
      [
        { kind: 'create', absolutePath: '/r/p', isDirectory: true },
        { kind: 'create', absolutePath: '/r/p/c/g.ts' }
      ]
    ])
    await answer(takeRead('/r'), ['p'])
    expectChildNeverRead(hook)

    act(() => {
      void hook.result.current.loadDir('/r/p', 0)
    })
    await answer(takeRead('/r/p'), ['c'])
    expect(names(hook, '/r/p')).toEqual(['c'])
  })

  it.each([
    ['deletion', [{ kind: 'delete', absolutePath: '/r/p' }]],
    [
      'replacement',
      [
        { kind: 'delete', absolutePath: '/r/p' },
        { kind: 'create', absolutePath: '/r/p', isDirectory: true }
      ]
    ]
  ] satisfies [string, FsChangeEvent[]][])(
    'suppresses a sparse ancestor %s before publication and reads a recreated descendant',
    async (kind, firstBatch) => {
      const { hook, worktreeId } = mountWorkspace('/r', ['/r/p/c', '/r/e'])
      await answer(takeRead('/r'), ['p', 'e'])
      act(() => {
        void hook.result.current.loadDir('/r/p/c', 1)
        void hook.result.current.loadDir('/r/e', 0)
      })
      await answer(takeRead('/r/p/c'), ['old.ts'])
      await answer(takeRead('/r/e'), ['sibling.ts'])
      expect(hook.result.current.dirCache['/r/p']).toBeUndefined()
      reads.started.length = 0

      await emitInOneTurn('/r', [firstBatch, [{ kind: 'delete', absolutePath: '/r/p/c/old.ts' }]])
      await answer(takeRead('/r'), kind === 'replacement' ? ['p', 'e'] : ['e'])
      expectChildNeverRead(hook)
      expect(names(hook, '/r/e')).toEqual(['sibling.ts'])
      expect([...useAppStore.getState().expandedDirs[worktreeId]]).toEqual(['/r/e'])

      await emit('/r', [
        { kind: 'create', absolutePath: '/r/p', isDirectory: true },
        { kind: 'create', absolutePath: '/r/p/c', isDirectory: true }
      ])
      await answer(takeRead('/r'), ['p', 'e'])
      act(() => {
        void hook.result.current.loadDir('/r/p/c', 1)
      })
      await answer(takeRead('/r/p/c'), ['new.ts'])
      expect(names(hook, '/r/p/c')).toEqual(['new.ts'])
    }
  )
})

describe('independent cache and expansion publications', () => {
  it('reads a recreated and re-expanded directory after an expansion-only purge publishes', async () => {
    const path = '/r/p/c'
    const { hook, worktreeId } = mountWorkspace('/r', [path])
    await answer(takeRead('/r'), ['p'])
    const cache = hook.result.current.dirCache

    await emit('/r', [{ kind: 'delete', absolutePath: path }])
    expect(hook.result.current.dirCache).toBe(cache)
    expect(useAppStore.getState().expandedDirs[worktreeId].has(path)).toBe(false)

    await emit('/r', [{ kind: 'create', absolutePath: path, isDirectory: true }])
    act(() => {
      useAppStore.setState({ expandedDirs: { [worktreeId]: new Set(['/r/p', path]) } })
    })
    expect(hook.result.current.dirCache).toBe(cache)
    await emit('/r', [{ kind: 'overflow', absolutePath: '/r' }])
    await answer(takeRead('/r'), ['p'])
    await answer(takeRead('/r/p'), ['c'])
    await answer(takeRead(path), ['new.ts'])
    expect(names(hook, path)).toEqual(['new.ts'])
  })

  it('skips stale expansion after the cache alone publishes the purge', async () => {
    const path = '/r/p/c'
    const { hook, worktreeId } = mountWorkspace('/r', [path], { heldExpansion: new Set([path]) })
    await answer(takeRead('/r'), ['p'])
    act(() => {
      void hook.result.current.loadDir(path, 1)
    })
    await answer(takeRead(path), ['old.ts'])
    reads.started.length = 0

    await emit('/r', [{ kind: 'delete', absolutePath: path }])
    expect(hook.result.current.dirCache[path]).toBeUndefined()
    expect(useAppStore.getState().expandedDirs[worktreeId].has(path)).toBe(false)
    await emit('/r', [{ kind: 'overflow', absolutePath: '/r' }])
    await answer(takeRead('/r'), ['p'])
    expect(reads.started).toEqual(['/r'])
    expect(hook.result.current.dirCache[path]).toBeUndefined()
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
