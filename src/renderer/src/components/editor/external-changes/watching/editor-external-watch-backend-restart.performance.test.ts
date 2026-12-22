// @vitest-environment happy-dom
// Perf contract for PR #77275: backend restart recovery must cost O(folders + openFiles),
// not O(folders^2) target scans or O(folders * openFiles) open-file scans.
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import {
  isWorktreeCatchUpPayload,
  ORCA_WORKTREE_FILE_CHANGE_EVENT
} from '@/runtime/files/watching/worktree-file-change-event'
import { useEditorExternalWatch } from '@/hooks/useEditorExternalWatch'
import * as crossPlatformPath from '../../../../../../shared/file-access/cross-platform-path'
import type { FileWatchSnapshot } from '../../../../../../shared/file-watch/file-watch-types'
import type { FsChangedPayload } from '../../../../../../shared/file-watch/filesystem-change-event'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { useSourceControlWatchConsumer } from './source-control-watch-consumers'
import { VISIBLE_FILE_WATCH_DELAY_MS, VisibleFileWatches } from './editor-visible-file-watches'
import type { VisibleFileWatchTarget } from './editor-visible-file-watch-targets'
import { __resetLocalWatchPauseStoreForTests } from '../reload-from-disk/editor-watch-pause-store'

const initial = useAppStore.getState()
const readyListeners = new Set<(incarnation: string) => void>()
const watchedRoots: string[] = []
const watchedFiles: string[] = []
const unwatchedFiles: string[] = []
const catchUps: FsChangedPayload[] = []
let snapshots = new Map<string, FileWatchSnapshot>()

const onFileChange = (event: WindowEventMap[typeof ORCA_WORKTREE_FILE_CHANGE_EVENT]): void => {
  if (isWorktreeCatchUpPayload(event.detail.payload)) {
    catchUps.push(event.detail.payload)
  }
}

const countIndex = <T>(items: T[]) => {
  let reads = 0
  const proxy = new Proxy(items, {
    get: (target, key, receiver) => {
      if (typeof key === 'string' && /^\d+$/.test(key)) {
        reads += 1
      }
      return Reflect.get(target, key, receiver)
    }
  })
  return { items: proxy, read: () => reads, reset: () => (reads = 0) }
}

beforeEach(() => {
  vi.useFakeTimers()
  __resetLocalWatchPauseStoreForTests()
  readyListeners.clear()
  watchedRoots.length = watchedFiles.length = unwatchedFiles.length = catchUps.length = 0
  snapshots = new Map()
  Object.assign(window, {
    api: {
      ...window.api,
      agentStatus: {
        ...window.api?.agentStatus,
        onBackendReady: (cb: (inc: string) => void) => (
          readyListeners.add(cb),
          () => {
            readyListeners.delete(cb)
          }
        )
      },
      fs: {
        ...window.api?.fs,
        watchWorktree: async (args: { worktreePath: string }) => {
          watchedRoots.push(args.worktreePath)
          return 'watching' as const
        },
        unwatchWorktree: async () => undefined,
        watchFile: async (args: { filePath: string }) => {
          watchedFiles.push(args.filePath)
          return {
            status: 'watching' as const,
            snapshot: snapshots.get(args.filePath) ?? {
              state: 'bound' as const,
              identity: '1:100',
              stamp: '10:1:1'
            }
          }
        },
        unwatchFile: async (id: string) => {
          unwatchedFiles.push(id)
        },
        pathsExist: async (args: { paths: string[] }) =>
          args.paths.map((filePath) => ({ path: filePath, exists: true })),
        readFile: async () => ({ content: 'before', isBinary: false, isImage: false }),
        findSymlinkBelowRoot: async () => null,
        resolveSymlinkedFiles: async (args: { filePaths: string[] }) =>
          args.filePaths.map(() => null),
        onFsChanged: () => () => {},
        onFileChanged: () => () => {},
        onWatchPaused: () => () => {}
      }
    }
  })
  window.addEventListener(ORCA_WORKTREE_FILE_CHANGE_EVENT, onFileChange)
})

afterEach(() => {
  cleanup()
  window.removeEventListener(ORCA_WORKTREE_FILE_CHANGE_EVENT, onFileChange)
  vi.restoreAllMocks()
  vi.useRealTimers()
  useAppStore.setState(initial, true)
  __resetLocalWatchPauseStoreForTests()
})

it('re-requests held local roots for each open window on backend restart and emits one catch-up resync each', async () => {
  const repo: Repo = {
    id: 'r1',
    path: '/repo-a',
    displayName: 'Repo A',
    badgeColor: '#000',
    addedAt: 0
  }
  const worktree = makeWorktree({ id: 'r1::/repo-a', repoId: 'r1', path: '/repo-a' })
  useAppStore.setState({
    repos: [repo],
    worktreesByRepo: { r1: [worktree] },
    activeWorktreeId: worktree.id,
    rightSidebarOpen: true,
    rightSidebarTab: 'explorer',
    rightSidebarExplorerView: 'files'
  })

  const win1 = renderHook(() => useEditorExternalWatch())
  const win2 = renderHook(() => useEditorExternalWatch())
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0)
  })
  expect(watchedRoots).toEqual(['/repo-a', '/repo-a'])
  expect(catchUps).toEqual([])

  watchedRoots.length = 0
  await act(async () => {
    readyListeners.forEach((fn) => fn('inc-2'))
    await vi.advanceTimersByTimeAsync(0)
  })
  const expected = {
    worktreePath: '/repo-a',
    events: [{ kind: 'overflow', absolutePath: '/repo-a' }],
    resync: true
  }
  expect(watchedRoots).toEqual(['/repo-a', '/repo-a'])
  expect(catchUps).toEqual([expected, expected])

  win1.unmount()
  win2.unmount()
  watchedRoots.length = catchUps.length = 0
  readyListeners.forEach((fn) => fn('inc-3'))
  await vi.advanceTimersByTimeAsync(0)
  expect(watchedRoots).toEqual([])
  expect(catchUps).toEqual([])
})

it('re-requests still-watched visible files on restart and reconciles only files edited during the gap, once', async () => {
  const makeTarget = (id: string, path: string): VisibleFileWatchTarget => ({
    fileId: id,
    worktreeId: 'wt-1',
    worktreePath: '/repo',
    documentPath: path,
    connectionId: undefined,
    runtimeEnvironmentId: null,
    access: { kind: 'user-file' }
  })
  const edited = makeTarget('tab-edited', '/outside/edited.md')
  const same = makeTarget('tab-same', '/outside/same.md')
  useAppStore.setState({
    openFiles: [
      {
        id: 'tab-edited',
        worktreeId: 'wt-1',
        filePath: edited.documentPath,
        relativePath: 'edited.md',
        language: 'markdown',
        isDirty: false,
        mode: 'edit',
        lastKnownDiskSignature: 'old-sig'
      },
      {
        id: 'tab-same',
        worktreeId: 'wt-1',
        filePath: same.documentPath,
        relativePath: 'same.md',
        language: 'markdown',
        isDirty: false,
        mode: 'edit',
        lastKnownDiskSignature: 'same-sig'
      }
    ]
  })
  snapshots.set(edited.documentPath, { state: 'bound', identity: '1:10', stamp: '10:1:1' })
  snapshots.set(same.documentPath, { state: 'bound', identity: '1:20', stamp: '20:1:1' })

  const reconciled: { path: string; kind: string }[] = []
  const watches = new VisibleFileWatches((payload, target) => {
    for (const event of payload.events) {
      reconciled.push({ path: target.documentPath ?? '', kind: event.kind })
    }
  })

  try {
    watches.sync(
      new Map([
        ['k-edited', edited],
        ['k-same', same]
      ]),
      useAppStore.getState().openFiles
    )
    await vi.advanceTimersByTimeAsync(VISIBLE_FILE_WATCH_DELAY_MS)
    reconciled.length = watchedFiles.length = unwatchedFiles.length = 0

    snapshots.set(edited.documentPath, { state: 'bound', identity: '1:10', stamp: '99:2:2' })
    watches.reacquire()
    await vi.advanceTimersByTimeAsync(0)

    expect(watchedFiles).toEqual([edited.documentPath, same.documentPath])
    expect(unwatchedFiles).toEqual([])
    expect(reconciled).toEqual([{ path: edited.documentPath, kind: 'update' }])
  } finally {
    watches.dispose()
  }
})

it('re-acquires a visible file watch when a tab is hidden and shown within 250 ms across a restart', async () => {
  const target: VisibleFileWatchTarget = {
    fileId: 'tab-brief',
    worktreeId: 'wt-1',
    worktreePath: '/repo',
    documentPath: '/outside/brief.md',
    connectionId: undefined,
    runtimeEnvironmentId: null,
    access: { kind: 'user-file' }
  }
  useAppStore.setState({
    openFiles: [
      {
        id: target.fileId,
        worktreeId: 'wt-1',
        filePath: target.documentPath,
        relativePath: 'brief.md',
        language: 'markdown',
        isDirty: false,
        mode: 'edit',
        lastKnownDiskSignature: 'sig-1'
      }
    ]
  })
  snapshots.set(target.documentPath, { state: 'bound', identity: '1:30', stamp: '10:1:1' })

  const reconciled: string[] = []
  const watches = new VisibleFileWatches((payload, t) => {
    for (const event of payload.events) {
      reconciled.push(`${t.documentPath}:${event.kind}`)
    }
  })

  try {
    watches.sync(new Map([['k-brief', target]]), useAppStore.getState().openFiles)
    await vi.advanceTimersByTimeAsync(VISIBLE_FILE_WATCH_DELAY_MS)
    watchedFiles.length = unwatchedFiles.length = reconciled.length = 0

    // Hide the tab, restart before the 250 ms release timer fires, then show it again.
    watches.sync(new Map(), useAppStore.getState().openFiles)
    await vi.advanceTimersByTimeAsync(100)
    snapshots.set(target.documentPath, { state: 'bound', identity: '1:30', stamp: '20:2:2' })
    watches.reacquire()
    expect(unwatchedFiles).toEqual([])
    watches.sync(new Map([['k-brief', target]]), useAppStore.getState().openFiles)
    await vi.advanceTimersByTimeAsync(VISIBLE_FILE_WATCH_DELAY_MS)

    expect(watchedFiles).toEqual([target.documentPath])
    expect(reconciled).toEqual([`${target.documentPath}:update`])
  } finally {
    watches.dispose()
  }
})

it('recovers N watched folders and N open files in O(folders + openFiles) operations at N=10 and N=100', async () => {
  async function measureRecovery(count: number) {
    cleanup()
    useAppStore.setState(initial, true)
    __resetLocalWatchPauseStoreForTests()
    watchedRoots.length = catchUps.length = 0

    const repos: Repo[] = []
    const worktreesByRepo: Record<string, ReturnType<typeof makeWorktree>[]> = {}
    const files: OpenFile[] = []
    const targets = Array.from({ length: count }, (_, idx) => {
      const repoId = `r-${idx}`
      const worktreePath = `/repo-${idx}`
      const worktreeId = `${repoId}::${worktreePath}`
      repos.push({
        id: repoId,
        path: worktreePath,
        displayName: repoId,
        badgeColor: '#000',
        addedAt: 0
      })
      worktreesByRepo[repoId] = [makeWorktree({ id: worktreeId, repoId, path: worktreePath })]
      files.push({
        id: `tab-${idx}`,
        worktreeId,
        filePath: `${worktreePath}/file-${idx}.ts`,
        relativePath: `file-${idx}.ts`,
        language: 'typescript',
        isDirty: false,
        mode: 'edit',
        lastKnownDiskSignature: `sig-${idx}`
      })
      return {
        worktreeId,
        worktreePath,
        connectionId: undefined,
        runtimeEnvironmentId: null
      }
    })
    const countedFiles = countIndex(files)
    useAppStore.setState({
      repos,
      worktreesByRepo,
      openFiles: countedFiles.items,
      activeWorktreeId: targets[0].worktreeId
    })

    const hook = renderHook(() => {
      for (let i = 0; i < targets.length; i += 1) {
        useSourceControlWatchConsumer(`sc-${count}-${i}`, targets[i])
      }
      useEditorExternalWatch()
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(watchedRoots.length).toBe(count)

    // Fresh openFiles reference ensures the per-worktree WeakMap index is cold when recovery starts.
    const freshCountedFiles = countIndex([...files])
    await act(async () => {
      useAppStore.setState({ openFiles: freshCountedFiles.items })
      await vi.advanceTimersByTimeAsync(0)
    })
    watchedRoots.length = catchUps.length = 0
    freshCountedFiles.reset()
    const normalizeSpy = vi.spyOn(crossPlatformPath, 'normalizeRuntimePathForComparison')

    await act(async () => {
      readyListeners.forEach((fn) => fn(`inc-${count}`))
      await vi.advanceTimersByTimeAsync(0)
    })

    const result = {
      recoveredRoots: watchedRoots.length,
      catchUps: catchUps.length,
      pathNormalizations: normalizeSpy.mock.calls.length,
      openFileReads: freshCountedFiles.read()
    }
    normalizeSpy.mockRestore()
    hook.unmount()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })
    return result
  }

  const small = await measureRecovery(10)
  const large = await measureRecovery(100)
  expect(small).toEqual({
    recoveredRoots: 10,
    catchUps: 10,
    pathNormalizations: 30,
    openFileReads: 10
  })
  expect(large).toEqual({
    recoveredRoots: 100,
    catchUps: 100,
    pathNormalizations: 300,
    openFileReads: 100
  })
})
