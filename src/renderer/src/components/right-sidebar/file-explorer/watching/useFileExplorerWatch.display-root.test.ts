// @vitest-environment happy-dom
import { act, cleanup } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { getDefaultSettings } from '../../../../../../shared/orca-profiles/constants'
import type {
  FsChangeEvent,
  FsChangedPayload
} from '../../../../../../shared/file-watch/filesystem-change-event'
import type * as DirectoryListingModule from '../tree/file-explorer-directory-listing'
import type { FileExplorerDirectoryListing } from '../tree/file-explorer-directory-listing'
import {
  captureFsListeners,
  mountWatchedWorkspace
} from './file-explorer-watched-tree-test-harness'

type DirectoryRead = {
  resolve: (listing: FileExplorerDirectoryListing) => void
  reject: (error: Error) => void
}

const reads = vi.hoisted(() => {
  const started: string[] = []
  const pending = new Map<string, DirectoryRead>()
  return { started, pending }
})
vi.mock('../tree/file-explorer-directory-listing', async (importOriginal) => ({
  ...(await importOriginal<typeof DirectoryListingModule>()),
  readFileExplorerDirectory: (_owner: unknown, _root: unknown, dirPath: string) => {
    reads.started.push(dirPath)
    const { promise, resolve, reject } = Promise.withResolvers<FileExplorerDirectoryListing>()
    reads.pending.set(dirPath, { resolve, reject })
    return promise
  }
}))

const ROOT = '/r'
const ANCESTOR = '/r/p'
const DISPLAY_ROOT = '/r/p/c'
const SIBLING = '/r/e'
const DELETE_ANCESTOR = { kind: 'delete', absolutePath: ANCESTOR } satisfies FsChangeEvent
const DELETE_CHILD_FILE = {
  kind: 'delete',
  absolutePath: `${DISPLAY_ROOT}/old.ts`
} satisfies FsChangeEvent
const OVERFLOW = { kind: 'overflow', absolutePath: ROOT } satisfies FsChangeEvent
const CREATE_ANCESTOR = {
  kind: 'create',
  absolutePath: ANCESTOR,
  isDirectory: true
} satisfies FsChangeEvent
const CREATE_DISPLAY_ROOT = {
  kind: 'create',
  absolutePath: DISPLAY_ROOT,
  isDirectory: true
} satisfies FsChangeEvent
const initial = useAppStore.getState()
const listeners: ((payload: FsChangedPayload) => void)[] = []

beforeEach(() => {
  vi.useFakeTimers()
  captureFsListeners(listeners)
})

afterEach(() => {
  cleanup()
  reads.started.length = 0
  reads.pending.clear()
  listeners.length = 0
  vi.useRealTimers()
  useAppStore.setState(initial, true)
})

function takeRead(dirPath: string): DirectoryRead {
  const read = reads.pending.get(dirPath)
  if (!read) {
    throw new Error(`no pending read of ${dirPath}`)
  }
  reads.pending.delete(dirPath)
  return read
}

function answer(read: DirectoryRead, names: string[]): Promise<void> {
  return act(async () => {
    read.resolve({
      entries: names.map((name) => ({ name, isDirectory: !name.includes('.'), isSymlink: false })),
      operationOwner: { kind: 'local' }
    })
  })
}

function deliver(...batches: FsChangeEvent[][]): void {
  for (const events of batches) {
    for (const listener of listeners) {
      listener({ worktreePath: ROOT, events })
    }
  }
}

const DISPLAY_OPTIONS = { displayRootPath: DISPLAY_ROOT }
const CREATE_DESCENDANT = {
  kind: 'create',
  absolutePath: `${DISPLAY_ROOT}/fresh.ts`,
  isDirectory: false
} satisfies FsChangeEvent

it.each([
  { signal: 'deferred creation and overflow', stored: false },
  { signal: 'bare overflow', stored: false },
  { signal: 'bare overflow', stored: true }
])(
  'C10-01 retains $signal joined to deletion (stored expansion $stored)',
  async ({ signal, stored }) => {
    const callers: string[] = []
    const options = {
      displayRootPath: DISPLAY_ROOT,
      loadEffects: true,
      onRead: (source: string, path: string) => callers.push(`${source} ${path}`)
    }
    const { hook, worktreeId } = mountWatchedWorkspace(
      ROOT,
      stored ? [SIBLING, DISPLAY_ROOT] : [SIBLING],
      options
    )
    await answer(takeRead(ROOT), ['p', 'e'])
    await answer(takeRead(DISPLAY_ROOT), ['old.ts'])
    await answer(takeRead(SIBLING), ['sibling.ts'])
    callers.length = 0
    reads.started.length = 0

    act(() => {
      deliver([OVERFLOW])
      vi.advanceTimersByTime(0)
      void hook.result.current.refreshDir(DISPLAY_ROOT)
    })
    const firstRoot = takeRead(ROOT)
    const staleChild = takeRead(DISPLAY_ROOT)
    await act(async () => deliver([DELETE_ANCESTOR, OVERFLOW]))
    expect(useAppStore.getState().expandedDirs[worktreeId].has(DISPLAY_ROOT)).toBe(false)
    expect(hook.result.current.effectiveExpanded.has(DISPLAY_ROOT)).toBe(true)

    const absentChild = takeRead(DISPLAY_ROOT)
    await act(async () => absentChild.reject(new Error('missing directory')))
    const cachedError = hook.result.current.dirCache[DISPLAY_ROOT]?.error
    expect(cachedError).toBeDefined()
    await answer(staleChild, ['stale.ts'])
    expect(hook.result.current.dirCache[DISPLAY_ROOT]).toEqual({ children: [], error: cachedError })

    if (signal === 'deferred creation and overflow') {
      hook.rerender({ ...options, isNativeDragOver: true })
      act(() => deliver([CREATE_DISPLAY_ROOT, OVERFLOW], [OVERFLOW]))
      hook.rerender(options)
    } else {
      act(() => deliver([OVERFLOW], [OVERFLOW], [OVERFLOW]))
    }
    expect(callers).toEqual([`watch-full ${ROOT}`, `load-effect ${DISPLAY_ROOT}`])
    expect(reads.started).toEqual([ROOT, DISPLAY_ROOT, DISPLAY_ROOT])

    await answer(firstRoot, ['e'])
    await answer(takeRead(SIBLING), ['sibling.ts'])
    act(() => vi.advanceTimersByTime(0))
    await answer(takeRead(ROOT), ['p', 'e'])
    await answer(takeRead(SIBLING), ['sibling.ts'])
    expect(callers).toEqual([
      `watch-full ${ROOT}`,
      `load-effect ${DISPLAY_ROOT}`,
      `watch-full ${ROOT}`,
      `watch-dir ${DISPLAY_ROOT}`
    ])
    await answer(takeRead(DISPLAY_ROOT), ['fresh.ts'])
    expect(reads.started).toEqual([
      ROOT,
      DISPLAY_ROOT,
      DISPLAY_ROOT,
      SIBLING,
      ROOT,
      SIBLING,
      DISPLAY_ROOT
    ])
    expect(reads.pending.size).toBe(0)
    expect(hook.result.current.dirCache[DISPLAY_ROOT]?.error).toBeUndefined()
    expect(hook.result.current.dirCache[DISPLAY_ROOT]?.children.map((node) => node.name)).toEqual([
      'fresh.ts'
    ])
  }
)

async function listDisplayRoot(stored: string[] = [SIBLING]) {
  const mounted = mountWatchedWorkspace(ROOT, stored, DISPLAY_OPTIONS)
  const { hook } = mounted
  await answer(takeRead(ROOT), ['p', 'e'])
  act(() => {
    void hook.result.current.loadDir(DISPLAY_ROOT, 1)
    void hook.result.current.loadDir(SIBLING, 0)
  })
  await answer(takeRead(DISPLAY_ROOT), ['old.ts'])
  await answer(takeRead(SIBLING), ['sibling.ts'])
  reads.started.length = 0
  return mounted
}

async function expectFreshDisplayRoot(hook: Awaited<ReturnType<typeof listDisplayRoot>>['hook']) {
  await answer(takeRead(ROOT), ['p', 'e'])
  await answer(takeRead(DISPLAY_ROOT), ['fresh.ts'])
  await answer(takeRead(SIBLING), ['sibling.ts'])
  expect(reads.started).toEqual([ROOT, SIBLING, DISPLAY_ROOT])
  expect(hook.result.current.dirCache[DISPLAY_ROOT]?.error).toBeUndefined()
  expect(hook.result.current.dirCache[DISPLAY_ROOT]?.children.map((node) => node.name)).toEqual([
    'fresh.ts'
  ])
  expect(hook.result.current.dirCache[SIBLING]?.children.map((node) => node.name)).toEqual([
    'sibling.ts'
  ])
}

async function cacheMissingDisplayRoot(hook: Awaited<ReturnType<typeof listDisplayRoot>>['hook']) {
  act(() => {
    void hook.result.current.refreshDir(DISPLAY_ROOT)
  })
  const failed = takeRead(DISPLAY_ROOT)
  await act(async () => failed.reject(new Error('missing directory')))
  expect(hook.result.current.dirCache[DISPLAY_ROOT]?.error).toBeDefined()
  reads.started.length = 0
}

it.each(['deferred flush', 'coverage debt', 'descendant creation'] as const)(
  'C9 recovers the cached display-root error through %s',
  async (recovery) => {
    const setPolicy = (followSymlinkedDirectories: boolean): void =>
      useAppStore.setState({
        settings: { ...getDefaultSettings('/home/u'), followSymlinkedDirectories }
      })
    setPolicy(false)
    const { hook } = await listDisplayRoot()
    const effective = hook.result.current.effectiveExpanded
    act(() => {
      deliver([DELETE_ANCESTOR, OVERFLOW])
      vi.advanceTimersByTime(0)
    })
    await answer(takeRead(ROOT), ['e'])
    await answer(takeRead(SIBLING), ['sibling.ts'])
    expect(reads.started).toEqual([ROOT, SIBLING])
    await cacheMissingDisplayRoot(hook)
    expect(hook.result.current.effectiveExpanded).toBe(effective)

    if (recovery === 'deferred flush') {
      hook.rerender({ ...DISPLAY_OPTIONS, isNativeDragOver: true })
      act(() => {
        deliver([CREATE_DISPLAY_ROOT, OVERFLOW])
        vi.advanceTimersByTime(0)
      })
      expect(reads.started).toEqual([])
      hook.rerender(DISPLAY_OPTIONS)
    } else if (recovery === 'coverage debt') {
      act(() => setPolicy(true))
      act(() => {
        deliver([CREATE_DESCENDANT])
        vi.advanceTimersByTime(0)
      })
      expect(reads.started).toEqual([])
      act(() => setPolicy(false))
    } else {
      act(() => deliver([CREATE_DESCENDANT, OVERFLOW]))
    }
    act(() => vi.advanceTimersByTime(0))
    expect(hook.result.current.effectiveExpanded).toBe(effective)
    await expectFreshDisplayRoot(hook)
  }
)

it.each([
  { kind: 'initially derived', stored: [SIBLING] },
  { kind: 'stored then derived', stored: [SIBLING, DISPLAY_ROOT] }
])(
  'C9 keeps a queued deletion refresh separate from recovery for a $kind root',
  async ({ stored }) => {
    const { hook, worktreeId } = await listDisplayRoot(stored)
    act(() => {
      deliver([OVERFLOW])
      vi.advanceTimersByTime(0)
      void hook.result.current.refreshDir(DISPLAY_ROOT)
    })
    const earlierRoot = takeRead(ROOT)
    const staleChild = takeRead(DISPLAY_ROOT)

    await act(async () => deliver([DELETE_ANCESTOR, OVERFLOW]))
    expect(useAppStore.getState().expandedDirs[worktreeId].has(DISPLAY_ROOT)).toBe(false)
    expect(hook.result.current.effectiveExpanded.has(DISPLAY_ROOT)).toBe(true)
    act(() => {
      deliver([OVERFLOW])
      vi.advanceTimersByTime(0)
    })
    expect(reads.started).toEqual([ROOT, DISPLAY_ROOT])
    await answer(staleChild, ['stale.ts'])
    expect(hook.result.current.dirCache[DISPLAY_ROOT]).toBeUndefined()

    await answer(earlierRoot, ['e'])
    await answer(takeRead(SIBLING), ['sibling.ts'])
    expect(reads.started).toEqual([ROOT, DISPLAY_ROOT, SIBLING])
    act(() => vi.advanceTimersByTime(0))
    await answer(takeRead(ROOT), ['e'])
    await answer(takeRead(SIBLING), ['sibling.ts'])
    expect(reads.started).toEqual([ROOT, DISPLAY_ROOT, SIBLING, ROOT, SIBLING])
    expect(hook.result.current.dirCache[DISPLAY_ROOT]).toBeUndefined()
    await cacheMissingDisplayRoot(hook)

    act(() => {
      deliver([OVERFLOW])
      vi.advanceTimersByTime(0)
    })
    await expectFreshDisplayRoot(hook)
  }
)

it.each([
  {
    finding: 'C7-01',
    change: 'sparse ancestor deletion and child creation',
    remove: [DELETE_ANCESTOR],
    oldRootContents: ['e'],
    recreate: CREATE_DISPLAY_ROOT
  },
  {
    finding: 'C7-01',
    change: 'sparse ancestor replacement and later ancestor rename-to',
    remove: [DELETE_ANCESTOR, CREATE_ANCESTOR],
    oldRootContents: ['p', 'e'],
    recreate: {
      kind: 'rename',
      oldAbsolutePath: '/r/incoming',
      absolutePath: ANCESTOR,
      isDirectory: true
    }
  },
  {
    finding: 'C8-01',
    change: 'a standalone overflow after an unreported recreation',
    remove: [DELETE_ANCESTOR],
    oldRootContents: ['e'],
    recreate: null
  }
] satisfies {
  finding: string
  change: string
  remove: FsChangeEvent[]
  oldRootContents: string[]
  recreate: FsChangeEvent | null
}[])(
  '$finding recovers a derived display root after $change',
  async ({ remove, oldRootContents, recreate }) => {
    const { hook, worktreeId } = mountWatchedWorkspace(ROOT, [SIBLING], {
      displayRootPath: DISPLAY_ROOT
    })
    const stored = useAppStore.getState().expandedDirs[worktreeId]
    const effective = hook.result.current.effectiveExpanded
    expect([...stored]).toEqual([SIBLING])
    expect([...effective]).toEqual([SIBLING, DISPLAY_ROOT])
    await answer(takeRead(ROOT), ['p', 'e'])
    act(() => {
      void hook.result.current.loadDir(DISPLAY_ROOT, 1)
      void hook.result.current.loadDir(SIBLING, 0)
    })
    await answer(takeRead(DISPLAY_ROOT), ['old.ts'])
    await answer(takeRead(SIBLING), ['before.ts'])
    const cache = hook.result.current.dirCache
    expect(cache[ANCESTOR]).toBeUndefined()
    reads.started.length = 0

    act(() => {
      deliver(remove, [DELETE_CHILD_FILE], [OVERFLOW])
      expect(hook.result.current.dirCache).toBe(cache)
      vi.advanceTimersByTime(0)
    })
    await answer(takeRead(ROOT), oldRootContents)
    await answer(takeRead(SIBLING), ['after.ts'])
    expect(reads.started).toEqual([ROOT, SIBLING])
    expect(hook.result.current.dirCache[DISPLAY_ROOT]).toBeUndefined()
    expect(hook.result.current.dirCache[SIBLING]?.children.map((node) => node.name)).toEqual([
      'after.ts'
    ])

    // A direct retry while the directory is missing can leave an error without changing expansion.
    act(() => {
      void hook.result.current.refreshDir(DISPLAY_ROOT)
    })
    const failed = takeRead(DISPLAY_ROOT)
    await act(async () => failed.reject(new Error('missing directory')))
    expect(hook.result.current.dirCache[DISPLAY_ROOT]?.error).toBeDefined()
    expect(useAppStore.getState().expandedDirs[worktreeId]).toBe(stored)
    expect(hook.result.current.effectiveExpanded).toBe(effective)
    reads.started.length = 0

    act(() => {
      deliver(recreate ? [recreate, OVERFLOW] : [OVERFLOW])
      vi.advanceTimersByTime(0)
    })
    await answer(takeRead(ROOT), ['p', 'e'])
    await answer(takeRead(DISPLAY_ROOT), ['fresh.ts'])
    await answer(takeRead(SIBLING), ['after.ts'])
    expect(reads.started).toEqual([ROOT, SIBLING, DISPLAY_ROOT])
    expect(hook.result.current.dirCache[DISPLAY_ROOT]?.error).toBeUndefined()
    expect(hook.result.current.dirCache[DISPLAY_ROOT]?.children.map((node) => node.name)).toEqual([
      'fresh.ts'
    ])
  }
)

it.each([
  { finding: 'C7-01', recovery: 'ancestor creation', events: [CREATE_ANCESTOR, OVERFLOW] },
  { finding: 'C8-01', recovery: 'standalone overflow', events: [OVERFLOW] }
])('$finding recovers an uncached first read with $recovery', async ({ events }) => {
  const { hook, worktreeId } = mountWatchedWorkspace(ROOT, [], { displayRootPath: DISPLAY_ROOT })
  await answer(takeRead(ROOT), ['p'])
  const cache = hook.result.current.dirCache
  const stored = useAppStore.getState().expandedDirs[worktreeId]
  const effective = hook.result.current.effectiveExpanded

  act(() => {
    void hook.result.current.loadDir(DISPLAY_ROOT, 1)
    // Keep the placeholder out of the cache while the underlying first read remains outstanding.
    hook.result.current.setDirCache(cache)
  })
  const firstRead = takeRead(DISPLAY_ROOT)
  expect(hook.result.current.isDirLoadOutstanding(DISPLAY_ROOT)).toBe(true)
  expect(hook.result.current.dirCache[DISPLAY_ROOT]).toBeUndefined()

  act(() => deliver([DELETE_ANCESTOR], [DELETE_CHILD_FILE]))
  expect(hook.result.current.dirCache).toBe(cache)
  expect(useAppStore.getState().expandedDirs[worktreeId]).toBe(stored)
  expect(hook.result.current.effectiveExpanded).toBe(effective)
  expect(hook.result.current.isDirLoadOutstanding(DISPLAY_ROOT)).toBe(false)
  await answer(firstRead, ['stale.ts'])
  expect(hook.result.current.dirCache).toBe(cache)
  expect(reads.started).toEqual([ROOT, DISPLAY_ROOT])

  act(() => {
    deliver(events)
    vi.advanceTimersByTime(0)
  })
  await answer(takeRead(ROOT), ['p'])
  await answer(takeRead(DISPLAY_ROOT), ['fresh.ts'])
  expect(reads.started).toEqual([ROOT, DISPLAY_ROOT, ROOT, DISPLAY_ROOT])
  expect(hook.result.current.dirCache[DISPLAY_ROOT]?.children.map((node) => node.name)).toEqual([
    'fresh.ts'
  ])
  expect(hook.result.current.loadingDirPaths.size).toBe(0)
})

it('C8-02 holds the stale cached child across delete, create and an old file event', async () => {
  const { hook } = mountWatchedWorkspace(ROOT)
  await answer(takeRead(ROOT), ['p'])
  act(() => {
    void hook.result.current.loadDir(DISPLAY_ROOT, 1)
  })
  await answer(takeRead(DISPLAY_ROOT), ['old.ts'])
  const cache = hook.result.current.dirCache
  expect(cache[ANCESTOR]).toBeUndefined()
  reads.started.length = 0

  act(() => {
    deliver([DELETE_ANCESTOR], [CREATE_ANCESTOR], [DELETE_CHILD_FILE])
    expect(hook.result.current.dirCache).toBe(cache)
    vi.advanceTimersByTime(0)
  })
  await answer(takeRead(ROOT), ['p'])
  expect(reads.started).toEqual([ROOT])
  expect(reads.pending.size).toBe(0)
  expect(hook.result.current.dirCache[DISPLAY_ROOT]).toBeUndefined()
  expect(hook.result.current.loadingDirPaths.size).toBe(0)
})

it('C8-02 holds the removed stored expansion until explicit re-expansion', async () => {
  const heldExpansion = new Set([DISPLAY_ROOT])
  const { hook, worktreeId } = mountWatchedWorkspace(ROOT, [DISPLAY_ROOT], { heldExpansion })
  await answer(takeRead(ROOT), ['p'])
  act(() => {
    void hook.result.current.loadDir(DISPLAY_ROOT, 1)
  })
  await answer(takeRead(DISPLAY_ROOT), ['old.ts'])
  reads.started.length = 0

  act(() => {
    deliver([DELETE_ANCESTOR])
    vi.advanceTimersByTime(0)
  })
  await answer(takeRead(ROOT), [])
  expect(hook.result.current.dirCache[DISPLAY_ROOT]).toBeUndefined()
  expect(hook.result.current.effectiveExpanded).toBe(heldExpansion)
  expect(useAppStore.getState().expandedDirs[worktreeId].has(DISPLAY_ROOT)).toBe(false)

  act(() => {
    deliver([CREATE_ANCESTOR, CREATE_DISPLAY_ROOT, OVERFLOW])
    vi.advanceTimersByTime(0)
  })
  await answer(takeRead(ROOT), ['p'])
  expect(reads.started).toEqual([ROOT, ROOT])
  expect(hook.result.current.dirCache[DISPLAY_ROOT]).toBeUndefined()

  act(() => {
    useAppStore.setState({ expandedDirs: { [worktreeId]: new Set([DISPLAY_ROOT]) } })
  })
  hook.rerender({})
  act(() => {
    deliver([OVERFLOW])
    vi.advanceTimersByTime(0)
  })
  await answer(takeRead(ROOT), ['p'])
  await answer(takeRead(DISPLAY_ROOT), ['fresh.ts'])
  expect(reads.started).toEqual([ROOT, ROOT, ROOT, DISPLAY_ROOT])
})
