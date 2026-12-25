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
  const userActs: string[] = []
  const pending = new Map<string, DirectoryRead>()
  return { started, userActs, pending }
})
vi.mock('../tree/file-explorer-directory-listing', async (importOriginal) => ({
  ...(await importOriginal<typeof DirectoryListingModule>()),
  readFileExplorerDirectory: (
    _owner: unknown,
    _root: unknown,
    dirPath: string,
    options?: { wakeWslDistro?: boolean }
  ) => {
    reads.started.push(dirPath)
    if (options?.wakeWslDistro) {
      reads.userActs.push(dirPath)
    }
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
  reads.userActs.length = 0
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
  { signal: 'deferred creation and overflow', stored: false, hasHeldExpansion: false },
  { signal: 'bare overflow', stored: false, hasHeldExpansion: false },
  { signal: 'bare overflow', stored: true, hasHeldExpansion: false },
  { signal: 'deferred creation and overflow', stored: true, hasHeldExpansion: true },
  { signal: 'bare overflow', stored: true, hasHeldExpansion: true },
  { signal: 'overflow before the pending read fails', stored: false, hasHeldExpansion: false },
  {
    signal: 'deferred delete, overflow, then descendant create',
    stored: false,
    hasHeldExpansion: false
  },
  {
    signal: 'deferred descendant create, overflow, then delete',
    stored: false,
    hasHeldExpansion: false
  }
])(
  'retains $signal joined to deletion (stored expansion $stored, held expansion $hasHeldExpansion)',
  async ({ signal, stored, hasHeldExpansion }) => {
    const heldExpansion = hasHeldExpansion ? new Set([DISPLAY_ROOT, SIBLING]) : undefined
    const remainsAbsent = signal === 'deferred descendant create, overflow, then delete'
    const overflowBeforeError = signal === 'overflow before the pending read fails'
    const callers: string[] = []
    const options = {
      displayRootPath: DISPLAY_ROOT,
      loadEffects: true,
      heldExpansion,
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
    if (heldExpansion) {
      expect(hook.result.current.effectiveExpanded).toBe(heldExpansion)
      expect(hook.result.current.dirCache[DISPLAY_ROOT]?.children ?? []).toEqual([])
    }
    if (overflowBeforeError) {
      act(() => deliver([OVERFLOW], [OVERFLOW]))
    }
    await act(async () => absentChild.reject(new Error('missing directory')))
    const cachedError = hook.result.current.dirCache[DISPLAY_ROOT]?.error
    expect(cachedError).toBeDefined()
    await answer(staleChild, ['stale.ts'])
    expect(hook.result.current.dirCache[DISPLAY_ROOT]).toEqual({ children: [], error: cachedError })

    if (heldExpansion) {
      const beforeRecovery = reads.started.slice()
      expect(beforeRecovery).toEqual([ROOT, DISPLAY_ROOT, DISPLAY_ROOT])
    }
    if (signal.startsWith('deferred')) {
      const mixed = signal !== 'deferred creation and overflow'
      // Isolate watcher admission after the mixed batch invalidates the already-observed error.
      const deferredOptions = { ...options, loadEffects: !mixed }
      hook.rerender({ ...deferredOptions, isNativeDragOver: true })
      const deleteDisplayRoot = { kind: 'delete', absolutePath: DISPLAY_ROOT } as const
      if (signal === 'deferred creation and overflow') {
        act(() => deliver([CREATE_DISPLAY_ROOT, OVERFLOW], [OVERFLOW]))
      } else if (remainsAbsent) {
        act(() => deliver([CREATE_DESCENDANT, OVERFLOW, deleteDisplayRoot]))
      } else {
        act(() => deliver([deleteDisplayRoot, OVERFLOW, CREATE_DESCENDANT]))
      }
      hook.rerender(deferredOptions)
    } else if (!overflowBeforeError) {
      act(() => deliver([OVERFLOW], [OVERFLOW], [OVERFLOW]))
    }
    expect(callers).toEqual([`watch-full ${ROOT}`, `load-effect ${DISPLAY_ROOT}`])
    expect(reads.started).toEqual([ROOT, DISPLAY_ROOT, DISPLAY_ROOT])

    await answer(firstRoot, ['e'])
    await answer(takeRead(SIBLING), ['sibling.ts'])
    act(() => vi.advanceTimersByTime(0))
    await answer(takeRead(ROOT), ['p', 'e'])
    await answer(takeRead(SIBLING), ['sibling.ts'])
    if (remainsAbsent) {
      expect(reads.started).toEqual([ROOT, DISPLAY_ROOT, DISPLAY_ROOT, SIBLING, ROOT, SIBLING])
      expect(reads.pending.size).toBe(0)
      return
    }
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
    if (heldExpansion) {
      hook.rerender({ ...options, heldExpansion: undefined })
      act(() => {
        useAppStore.setState({ expandedDirs: { [worktreeId]: new Set([DISPLAY_ROOT, SIBLING]) } })
      })
      expect(useAppStore.getState().expandedDirs[worktreeId].has(DISPLAY_ROOT)).toBe(true)
      expect(reads.pending.size).toBe(0)
    }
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
  'recovers the cached display-root error through %s',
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
  'keeps a queued deletion refresh separate from recovery for a $kind root',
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
    change: 'sparse ancestor deletion and child creation',
    remove: [DELETE_ANCESTOR],
    oldRootContents: ['e'],
    recreate: CREATE_DISPLAY_ROOT
  },
  {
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
    change: 'a standalone overflow after an unreported recreation',
    remove: [DELETE_ANCESTOR],
    oldRootContents: ['e'],
    recreate: null
  }
] satisfies {
  change: string
  remove: FsChangeEvent[]
  oldRootContents: string[]
  recreate: FsChangeEvent | null
}[])(
  'recovers a derived display root after $change',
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
  { recovery: 'ancestor creation', events: [CREATE_ANCESTOR, OVERFLOW] },
  { recovery: 'standalone overflow', events: [OVERFLOW] }
])('recovers an uncached first read with $recovery', async ({ events }) => {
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

it('holds the stale cached child across delete, create and an old file event', async () => {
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

it('holds the removed stored expansion until explicit re-expansion', async () => {
  const heldExpansion = new Set([ANCESTOR, DISPLAY_ROOT])
  const { hook, worktreeId } = mountWatchedWorkspace(ROOT, [...heldExpansion], { heldExpansion })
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
    useAppStore.setState({ expandedDirs: { [worktreeId]: new Set([ANCESTOR, DISPLAY_ROOT]) } })
  })
  hook.rerender({})
  act(() => {
    deliver([OVERFLOW])
    vi.advanceTimersByTime(0)
  })
  await answer(takeRead(ROOT), ['p'])
  await answer(takeRead(ANCESTOR), ['c'])
  await answer(takeRead(DISPLAY_ROOT), ['fresh.ts'])
  expect(reads.started).toEqual([ROOT, ROOT, ROOT, ANCESTOR, DISPLAY_ROOT])
})

it('does not retry an error from the cache snapshot held across a purge', async () => {
  const { hook } = await listDisplayRoot()
  await cacheMissingDisplayRoot(hook)
  hook.rerender({ ...DISPLAY_OPTIONS, heldCache: hook.result.current.dirCache })
  act(() => {
    deliver([OVERFLOW])
    vi.advanceTimersByTime(0)
  })
  const earlierRoot = takeRead(ROOT)
  await act(async () => deliver([DELETE_ANCESTOR, OVERFLOW]))
  act(() => deliver([OVERFLOW]))
  await answer(earlierRoot, ['e'])
  await answer(takeRead(SIBLING), ['sibling.ts'])
  act(() => vi.advanceTimersByTime(0))
  await answer(takeRead(ROOT), ['e'])
  await answer(takeRead(SIBLING), ['sibling.ts'])
  expect(reads.started).toEqual([ROOT, SIBLING, ROOT, SIBLING])
  expect(hook.result.current.dirCache[DISPLAY_ROOT]).toBeUndefined()
})

it('retains same-session coverage debt after a joined wave skips the displayed dir', async () => {
  const setPolicy = (followSymlinkedDirectories: boolean): void =>
    useAppStore.setState({
      settings: { ...getDefaultSettings('/home/u'), followSymlinkedDirectories }
    })
  setPolicy(false)
  const { hook } = await listDisplayRoot()
  const session = hook.result.current.getLoadSession()
  act(() => {
    deliver([OVERFLOW])
    vi.advanceTimersByTime(0)
  })
  const earlierRoot = takeRead(ROOT)
  await act(async () => deliver([DELETE_ANCESTOR, OVERFLOW]))
  act(() => setPolicy(true))
  act(() => deliver([OVERFLOW]))
  act(() => setPolicy(false))
  expect(hook.result.current.getLoadSession()).toBe(session)
  await answer(earlierRoot, ['e'])
  await answer(takeRead(SIBLING), ['sibling.ts'])
  act(() => vi.advanceTimersByTime(0))
  await answer(takeRead(ROOT), ['e'])
  await answer(takeRead(SIBLING), ['sibling.ts'])
  expect(reads.started).toEqual([ROOT, SIBLING, ROOT, SIBLING])

  reads.started.length = 0
  act(() => {
    deliver([{ kind: 'update', absolutePath: `${SIBLING}/sibling.ts` }])
    vi.advanceTimersByTime(0)
  })
  await expectFreshDisplayRoot(hook)
  expect(hook.result.current.getLoadSession()).toBe(session)
})

it('preserves a creation after overflow in the same payload without a cache error', async () => {
  const { hook } = await listDisplayRoot()
  act(() => {
    deliver([OVERFLOW])
    vi.advanceTimersByTime(0)
  })
  const earlierRoot = takeRead(ROOT)
  await act(async () => deliver([DELETE_ANCESTOR, OVERFLOW]))
  expect(hook.result.current.dirCache[DISPLAY_ROOT]).toBeUndefined()
  act(() => deliver([OVERFLOW, CREATE_DESCENDANT]))
  await answer(earlierRoot, ['e'])
  await answer(takeRead(SIBLING), ['sibling.ts'])
  expect(reads.started).toEqual([ROOT, SIBLING])

  reads.started.length = 0
  act(() => vi.advanceTimersByTime(0))
  await expectFreshDisplayRoot(hook)
})

it.each(['listed', 'failed'])(
  'defers a hidden %s descendant on overflow and revalidates it when its ancestor opens',
  async (initialRead) => {
    const { hook, worktreeId } = mountWatchedWorkspace(ROOT, [ANCESTOR, DISPLAY_ROOT], {
      loadEffects: true
    })
    await answer(takeRead(ROOT), ['p'])
    await answer(takeRead(ANCESTOR), ['c'])
    const previous = takeRead(DISPLAY_ROOT)
    await (initialRead === 'failed'
      ? act(async () => previous.reject(new Error('temporarily unavailable')))
      : answer(previous, ['old.ts']))
    act(() => useAppStore.getState().toggleDir(worktreeId, ANCESTOR))
    reads.started.length = 0
    act(() => {
      deliver([OVERFLOW])
      vi.advanceTimersByTime(0)
    })
    await answer(takeRead(ROOT), ['p'])
    expect(reads.started).toEqual([ROOT])
    act(() => useAppStore.getState().toggleDir(worktreeId, ANCESTOR))
    await answer(takeRead(ANCESTOR), ['c'])
    await answer(takeRead(DISPLAY_ROOT), ['fresh.ts'])
    expect(hook.result.current.dirCache[DISPLAY_ROOT]?.children.map((node) => node.name)).toEqual([
      'fresh.ts'
    ])
  }
)

it('caps the reads of reopened descendants and treats only the opened parent as a user act', async () => {
  const names = Array.from({ length: 40 }, (_, index) => `d${index}`)
  const children = names.map((name) => `${ANCESTOR}/${name}`)
  const { worktreeId } = mountWatchedWorkspace(ROOT, children, { loadEffects: true })
  await answer(takeRead(ROOT), ['p'])
  expect(reads.started).toEqual([ROOT])

  act(() => useAppStore.getState().toggleDir(worktreeId, ANCESTOR))
  expect(reads.started).toEqual([ROOT, ANCESTOR])
  await answer(takeRead(ANCESTOR), names)
  expect(reads.pending.size).toBe(16)

  while (reads.pending.size > 0) {
    await answer(takeRead([...reads.pending.keys()][0]), ['fresh.ts'])
    expect(reads.pending.size).toBeLessThanOrEqual(16)
  }
  expect(reads.started).toEqual([ROOT, ANCESTOR, ...children])
  expect(reads.userActs).toEqual([ANCESTOR])
})

it('re-reads only the reopened parent and its stale child, not the rest of the tree', async () => {
  const { worktreeId } = mountWatchedWorkspace(ROOT, [ANCESTOR, DISPLAY_ROOT, SIBLING], {
    loadEffects: true
  })
  const answerAll = async (): Promise<void> => {
    while (reads.pending.size > 0) {
      const [dirPath] = reads.pending.keys()
      await answer(
        takeRead(dirPath),
        { [ROOT]: ['p', 'e'], [ANCESTOR]: ['c'] }[dirPath] ?? ['a.ts']
      )
    }
  }
  await answerAll()
  act(() => useAppStore.getState().toggleDir(worktreeId, ANCESTOR))
  act(() => {
    deliver([OVERFLOW])
    vi.advanceTimersByTime(0)
  })
  await answerAll()
  reads.started.length = 0
  act(() => useAppStore.getState().toggleDir(worktreeId, ANCESTOR))
  await answerAll()
  expect(reads.started).toEqual([ANCESTOR, DISPLAY_ROOT])
})

it('leaves listings inside a closed parent dormant on return to the repository root', async () => {
  const scope = '/r/p/node_modules'
  const child = `${scope}/c`
  const { hook } = mountWatchedWorkspace(ROOT, [child], { displayRootPath: scope })
  await answer(takeRead(ROOT), ['p'])
  expect(hook.result.current.effectiveExpanded.has(child)).toBe(true)
  hook.rerender({})
  act(() => {
    deliver([OVERFLOW])
    vi.advanceTimersByTime(0)
  })
  await answer(takeRead(ROOT), ['p'])
  expect(reads.started).toEqual([ROOT, ROOT])
})
