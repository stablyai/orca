// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import {
  isWorktreeCatchUpPayload,
  ORCA_WORKTREE_FILE_CHANGE_EVENT
} from '@/runtime/files/watching/worktree-file-change-event'
import { useEditorExternalWatch } from '@/hooks/useEditorExternalWatch'
import type { FileWatchSnapshot } from '../../../../../../shared/file-watch/file-watch-types'
import type { FsChangedPayload } from '../../../../../../shared/file-watch/filesystem-change-event'
import type { Repo } from '../../../../../../shared/repository/repo-types'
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
        readFile: async () => ({ content: 'before', isBinary: false, isImage: false }),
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
