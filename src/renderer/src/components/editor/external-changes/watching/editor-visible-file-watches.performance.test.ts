// @vitest-environment happy-dom
// Guards #69640: only on-screen files outside the workspace watch get a file watch, and showing one reloads it only when it changed.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { workspaceOwnerKeys } from '@/lib/workspace/ownership/worktree-runtime-owner-state'
import {
  getOpenFilesForExternalFileChange,
  ORCA_EDITOR_EXTERNAL_FILE_CHANGE_EVENT,
  type EditorPathMutationTarget
} from '@/components/editor/autosave/editor-autosave'
import { externalChangeRecordViewIds } from '@/components/editor/model-lifetime/buffer-text/editor-buffer-adapter'
import {
  countIo,
  expectIoAtScale
} from '../../../../../../shared/testing/operation-count.test-support'
import type {
  FileChangedPayload,
  FileWatchApi,
  FileWatchSnapshot
} from '../../../../../../shared/file-watch/file-watch-types'
import type { Tab } from '../../../../../../shared/workspace-layout/tab-groups/tab-types'
import { getDiskBaselineSignature } from '../../../../../../shared/file-write/disk-baseline-signature'
import { buildEditorExternalWatchEventHandler } from './editor-external-watch-event-reconciliation'
import { selectVisibleFileWatchTargets } from './editor-visible-file-watch-targets'
import { VISIBLE_FILE_WATCH_DELAY_MS, VisibleFileWatches } from './editor-visible-file-watches'

const WORKSPACE = 'R1::/repo'
const initial = useAppStore.getState()
const io = countIo()
const readFile = vi.hoisted(() => vi.fn(async () => ({ content: 'text', isBinary: false })))
vi.mock('@/runtime/files/reads/runtime-file-read-client', () => ({
  readRuntimeFileContent: readFile
}))
const disk = new Map<string, FileWatchSnapshot>()
let listener: ((payload: FileChangedPayload) => void) | undefined
let reloads: string[][] = []
let watches: VisibleFileWatches
let dispose: () => void
let deferWatchAnswers = false
let pendingWatchAnswers: (() => void)[] = []

const bound = (stamp: string, identity = 'ino-1'): FileWatchSnapshot => ({
  state: 'bound',
  identity,
  stamp
})

const fsApi: FileWatchApi = {
  watchFile: io.wrap('rpc', async ({ filePath }) => {
    if (deferWatchAnswers) {
      await new Promise<void>((resolve) => {
        pendingWatchAnswers.push(resolve)
      })
    }
    return {
      status: 'watching' as const,
      snapshot: disk.get(filePath) ?? bound('initial')
    }
  }),
  unwatchFile: io.wrap('rpc', async () => undefined),
  onFileChanged: (callback) => {
    listener = callback
    return () => (listener = undefined)
  }
}

function onReload(event: Event): void {
  const detail = (event as CustomEvent<EditorPathMutationTarget>).detail
  const files = getOpenFilesForExternalFileChange(useAppStore.getState().openFiles, detail)
  reloads.push(files.map((file) => file.filePath))
}

function tab(id: string, groupId: string, entityId: string): Tab {
  return {
    id,
    entityId,
    groupId,
    worktreeId: WORKSPACE,
    contentType: 'editor',
    label: id,
    customLabel: null,
    color: null,
    sortOrder: 0,
    createdAt: 0
  }
}

/** Opens these outside files as tabs, and shows the given one in each editor group. */
function openFiles(paths: string[], shown: string[]): void {
  useAppStore.setState({
    repos: [{ id: 'R1', path: '/repo', displayName: 'R1', badgeColor: '#000', addedAt: 0 }],
    worktreesByRepo: { R1: [makeWorktree({ id: WORKSPACE, repoId: 'R1', path: '/repo' })] },
    activeWorktreeId: WORKSPACE,
    openFiles: paths.map((filePath) => ({
      id: filePath,
      filePath,
      relativePath: filePath,
      worktreeId: WORKSPACE,
      language: 'markdown',
      isDirty: false,
      mode: 'edit' as const
    })),
    unifiedTabsByWorktree: {
      [WORKSPACE]: shown.flatMap((_shownPath, group) =>
        paths.map((filePath) => tab(`g${group}:${filePath}`, `g${group}`, filePath))
      )
    }
  })
  show(shown)
}

function show(shown: string[]): void {
  useAppStore.setState({
    groupsByWorktree: {
      [WORKSPACE]: shown.map((path, group) => ({
        id: `g${group}`,
        worktreeId: WORKSPACE,
        activeTabId: `g${group}:${path}`,
        tabOrder: []
      }))
    }
  })
  syncWatches()
}

function syncWatches(): void {
  const state = useAppStore.getState()
  watches.sync(
    selectVisibleFileWatchTargets(state, () => false, 0),
    state.openFiles
  )
}

async function settle(): Promise<void> {
  await vi.advanceTimersByTimeAsync(1_000)
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 (X11; Linux x86_64)' })
  Reflect.set(window, 'api', { fs: fsApi })
  window.addEventListener(ORCA_EDITOR_EXTERNAL_FILE_CHANGE_EVENT, onReload)
  const handler = buildEditorExternalWatchEventHandler(() => [])
  dispose = handler.dispose
  watches = new VisibleFileWatches(handler.reconcileFileWatch)
  reloads = []
  disk.clear()
  deferWatchAnswers = false
  pendingWatchAnswers = []
  readFile.mockReset()
  readFile.mockResolvedValue({ content: 'text', isBinary: false })
})

afterEach(() => {
  deferWatchAnswers = false
  pendingWatchAnswers.splice(0).forEach((resolve) => resolve())
  watches.dispose()
  dispose()
  window.removeEventListener(ORCA_EDITOR_EXTERNAL_FILE_CHANGE_EVENT, onReload)
  useAppStore.setState(initial, true)
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('visible file watches', () => {
  it('watches only the shown file of N open outside files', async () => {
    await expectIoAtScale(
      (size) => Array.from({ length: size + 1 }, (_, index) => `/outside/f${index}.md`),
      async (paths) => {
        openFiles(paths, [paths[0]])
        await settle()
      },
      {
        n: 200,
        ceiling: { fs: 0, rpc: 1, sql: 0 },
        io,
        cleanup: async () => {
          watches.sync(new Map(), [])
          await settle()
        }
      }
    )
  })

  it('coalesces rapid shows inside the delay and watches only the settled file at scale', async () => {
    await expectIoAtScale(
      (size) => Array.from({ length: size + 1 }, (_, index) => `/outside/rapid-${index}.md`),
      async (paths, size) => {
        const beforeSwitch = io.read()
        openFiles(paths, [paths[0]])
        for (let index = 1; index <= size; index += 1) {
          await vi.advanceTimersByTimeAsync(100)
          show([paths[index]])
        }
        expect(io.delta(beforeSwitch).rpc, `during ${size} rapid switches`).toBe(0)
        await vi.advanceTimersByTimeAsync(VISIBLE_FILE_WATCH_DELAY_MS)
      },
      {
        n: 100,
        ceiling: { fs: 0, rpc: 1, sql: 0 },
        io,
        cleanup: async () => {
          watches.sync(new Map(), [])
          await settle()
        }
      }
    )
  })

  it('keeps an active watch armed when hidden and re-shown inside the delay', async () => {
    const paths = ['/outside/a.md', '/outside/b.md']
    openFiles(paths, [paths[0]])
    await settle()
    const before = io.read()
    show([paths[1]])
    await vi.advanceTimersByTimeAsync(VISIBLE_FILE_WATCH_DELAY_MS - 50)
    show([paths[0]])
    await settle()
    expect(io.delta(before).rpc).toBe(0)
  })

  it('re-selects on a tab switch without walking open files or other workspaces', () => {
    for (const size of [200, 2000]) {
      const paths = Array.from({ length: size + 1 }, (_, index) => `/outside/f${index}.md`)
      openFiles(paths, [paths[0]])
      let otherTabReads = 0
      const otherTabs = Array.from({ length: size }, (_, index): Tab => {
        const row = tab(`other${index}`, 'other', `/other/f${index}.md`)
        return Object.defineProperty({ ...row, worktreeId: 'R1::/other' }, 'id', {
          get: () => ((otherTabReads += 1), row.id),
          enumerable: true
        })
      })
      useAppStore.setState({
        unifiedTabsByWorktree: {
          ...useAppStore.getState().unifiedTabsByWorktree,
          'R1::/other': otherTabs
        }
      })
      let fileReads = 0
      const counted = new Proxy(useAppStore.getState().openFiles, {
        get(files, key, receiver) {
          fileReads += typeof key === 'string' && /^\d+$/.test(key) ? 1 : 0
          return Reflect.get(files, key, receiver)
        }
      })
      let coverageChecks = 0
      const isLinkWatched = (): boolean => {
        coverageChecks += 1
        return false
      }
      const select = (): number =>
        selectVisibleFileWatchTargets(
          { ...useAppStore.getState(), openFiles: counted },
          isLinkWatched,
          0
        ).size
      expect(select()).toBe(1)
      useAppStore.getState().activateTab(`g0:${paths[1]}`, { worktreeId: WORKSPACE })
      fileReads = 0
      otherTabReads = 0
      coverageChecks = 0
      expect(select()).toBe(1)
      // One shown tab: one look-up and one coverage check, whatever the number of open files and tabs.
      expect({ fileReads, otherTabReads, coverageChecks }, `at size ${size}`).toEqual({
        fileReads: 0,
        otherTabReads: 0,
        coverageChecks: 1
      })
      watches.sync(new Map(), [])
    }
  })

  it('skips reloads and disk reads for unbaselined clean tabs released before answer and re-shown', async () => {
    for (const size of [10, 1000]) {
      useAppStore.setState(initial, true)
      const paths = Array.from({ length: size + 1 }, (_, index) => `/outside/unloaded-${index}.md`)
      deferWatchAnswers = true
      openFiles(paths, [paths[0]])
      await vi.advanceTimersByTimeAsync(VISIBLE_FILE_WATCH_DELAY_MS)
      expect(pendingWatchAnswers).toHaveLength(1)
      // Hide and release before the first watchFile answer arrives.
      show([paths[1]])
      await vi.advanceTimersByTimeAsync(VISIBLE_FILE_WATCH_DELAY_MS)
      const staleAnswer = pendingWatchAnswers.shift()
      deferWatchAnswers = false
      staleAnswer?.()
      pendingWatchAnswers.splice(0).forEach((resolve) => resolve())
      await settle()
      reloads = []
      readFile.mockClear()
      // Re-show without any lastKnownDiskSignature: never loaded, so 0 disk reads and 0 reloads.
      show([paths[0]])
      await settle()
      expect(
        { reloads: reloads.length, diskReads: readFile.mock.calls.length },
        `at size ${size}`
      ).toEqual({ reloads: 0, diskReads: 0 })
      watches.sync(new Map(), [])
      await settle()
    }
  })

  it('catches up a baselined re-shown file by checking only that file, whatever the number of open files', async () => {
    for (const size of [1, 1000]) {
      useAppStore.setState(initial, true)
      const paths = Array.from({ length: size + 1 }, (_, index) => `/outside/f${index}.md`)
      deferWatchAnswers = true
      openFiles(paths, [paths[0]])
      await vi.advanceTimersByTimeAsync(VISIBLE_FILE_WATCH_DELAY_MS)
      // Hidden and released before its first watch answered, so the next show has no snapshot to compare.
      show([paths[1]])
      await vi.advanceTimersByTimeAsync(VISIBLE_FILE_WATCH_DELAY_MS)
      deferWatchAnswers = false
      pendingWatchAnswers.splice(0).forEach((resolve) => resolve())
      await settle()
      useAppStore.getState().setLastKnownDiskSignature(paths[0], getDiskBaselineSignature('text'))
      let fileReads = 0
      useAppStore.setState({
        openFiles: new Proxy(useAppStore.getState().openFiles, {
          get(target, key, receiver) {
            fileReads += typeof key === 'string' && /^\d+$/.test(key) ? 1 : 0
            return Reflect.get(target, key, receiver)
          }
        })
      })
      show([paths[0]])
      fileReads = 0
      reloads = []
      readFile.mockClear()
      await settle()
      expect(
        { fileReads, reloads: reloads.length, diskReads: readFile.mock.calls.length },
        `at size ${size}`
      ).toEqual({ fileReads: 0, reloads: 0, diskReads: 1 })
      watches.sync(new Map(), [])
      await settle()
    }
  })

  it('does not reload when catchUp verification read fails', async () => {
    const paths = ['/outside/a.md', '/outside/b.md']
    openFiles(paths, [paths[0]])
    useAppStore.getState().setLastKnownDiskSignature(paths[0], getDiskBaselineSignature('before'))
    readFile.mockRejectedValueOnce(new Error('EACCES'))
    reloads = []
    await settle()
    expect(readFile).toHaveBeenCalledTimes(1)
    expect(reloads).toEqual([])
  })

  it('leaves a file alone on first show, then reloads it only when it changed', async () => {
    const paths = Array.from({ length: 201 }, (_, index) => `/outside/f${index}.md`)
    openFiles(paths, [paths[0]])
    useAppStore.getState().setLastKnownDiskSignature(paths[0], getDiskBaselineSignature('text'))
    await settle()
    // First show: the panel just read the file, so nothing says it changed.
    expect(reloads).toEqual([])

    let before = io.read()
    useAppStore.setState({
      activeWorktreeId: WORKSPACE,
      openFiles: [...useAppStore.getState().openFiles]
    })
    syncWatches()
    await settle()
    expect(io.delta(before).rpc).toBe(0)

    show([paths[1]])
    useAppStore.getState().setLastKnownDiskSignature(paths[1], getDiskBaselineSignature('text'))
    await settle()
    reloads = []
    before = io.read()
    show([paths[0]])
    await settle()
    // Shown again unchanged: one watch and one release, no reload.
    expect(io.delta(before).rpc).toBe(2)
    expect(reloads).toEqual([])

    disk.set(paths[1], bound('written while hidden'))
    show([paths[1]])
    await settle()
    expect(reloads).toEqual([[paths[1]]])
  })

  it('reloads a baselined file that changed while hidden when its first watch never answered', async () => {
    // Linux keeps the NFC and NFD spellings as two files; unsaved edits in the other must not hold this reload back.
    const paths = ['/outside/\u00e9.md', '/outside/b.md', '/outside/e\u0301.md']
    openFiles(paths, [paths[0]])
    useAppStore.getState().setLastKnownDiskSignature(paths[0], getDiskBaselineSignature('before'))
    useAppStore.getState().markFileDirty(paths[2], true)
    // Hidden before the first reply: no snapshot was recorded for it.
    show([paths[1]])
    await settle()
    disk.set(paths[0], bound('written while hidden'))
    reloads = []
    show([paths[0]])
    await settle()
    expect(reloads).toEqual([[paths[0]]])
  })

  it('does not flag unsaved edits without a disk baseline when the first watch never answered', async () => {
    const paths = ['/outside/a.md', '/outside/b.md']
    openFiles(paths, [paths[0]])
    useAppStore.getState().markFileDirty(paths[0], true)
    show([paths[1]])
    await settle()
    show([paths[0]])
    await settle()
    expect(useAppStore.getState().openFiles[0].externalMutation).toBeFalsy()

    listener?.({ filePath: paths[0], kind: 'update', snapshot: bound('write') })
    await settle()
    expect(useAppStore.getState().openFiles[0].externalMutation).toBe('changed')
  })

  it('flags unsaved edits when a write lands before the re-shown watch answers', async () => {
    const paths = ['/outside/a.md', '/outside/b.md']
    openFiles(paths, [paths[0]])
    useAppStore.getState().markFileDirty(paths[0], true)
    show([paths[1]])
    await settle()
    disk.set(paths[0], bound('write'))
    deferWatchAnswers = true
    show([paths[0]])
    await vi.advanceTimersByTimeAsync(VISIBLE_FILE_WATCH_DELAY_MS)
    listener?.({ filePath: paths[0], kind: 'update', snapshot: bound('write') })
    deferWatchAnswers = false
    pendingWatchAnswers.splice(0).forEach((resolve) => resolve())
    await settle()
    expect(useAppStore.getState().openFiles[0].externalMutation).toBe('changed')
  })

  it('reads only store fields the hook subscribes to', () => {
    openFiles(['/outside/a.md'], ['/outside/a.md'])
    const subscribed = new Set<PropertyKey>([
      ...workspaceOwnerKeys,
      ...Object.keys({
        openFiles: 0,
        groupsByWorktree: 0,
        unifiedTabsByWorktree: 0,
        floatingWorkspacePanelOpen: 0,
        floatingWorkspaceEnabledForWindow: 0
      })
    ])
    const unsubscribed = new Set<PropertyKey>()
    const state = new Proxy(useAppStore.getState(), {
      get(target, key, receiver) {
        if (!subscribed.has(key)) {
          unsubscribed.add(key)
        }
        return Reflect.get(target, key, receiver)
      }
    })
    expect(selectVisibleFileWatchTargets(state, () => false, 0).size).toBe(1)
    expect([...unsubscribed]).toEqual([])
  })

  it('reloads once per write and per atomic save, with one watch for two splits', async () => {
    const path = '/outside/notes.md'
    const before = io.read()
    openFiles([path], [path, path])
    await settle()
    expect(io.delta(before).rpc).toBe(1)
    reloads = []

    listener?.({ filePath: path, kind: 'update', snapshot: bound('write') })
    await settle()
    expect(reloads).toEqual([[path]])
    for (const identity of ['ino-2', 'ino-3']) {
      listener?.({ filePath: path, kind: 'update', snapshot: bound('save', identity) })
      await settle()
    }
    expect(reloads).toHaveLength(3)
  })

  it('shows a deleted file as deleted and clears it when the file returns', async () => {
    const path = '/outside/gone.md'
    openFiles([path], [path])
    await settle()
    reloads = []

    listener?.({ filePath: path, kind: 'delete', snapshot: { state: 'missing' } })
    await settle()
    expect(useAppStore.getState().openFiles[0].externalMutation).toBe('deleted')

    listener?.({ filePath: path, kind: 'update', snapshot: bound('back', 'ino-9') })
    await settle()
    expect(useAppStore.getState().openFiles[0].externalMutation).toBeFalsy()
    expect(reloads).toEqual([[path]])
  })

  it('clears a deleted mark when a re-shown clean or dirty file is back with the same text', async () => {
    for (const dirty of [false, true]) {
      useAppStore.setState(initial, true)
      const paths = ['/outside/a.md', '/outside/b.md']
      openFiles(paths, [paths[0]])
      show([paths[1]])
      await settle()
      if (dirty) {
        useAppStore.getState().markFileDirty(paths[0], true)
      }
      useAppStore.getState().setLastKnownDiskSignature(paths[0], getDiskBaselineSignature('text'))
      useAppStore.getState().setExternalMutation(paths[0], 'deleted')
      show([paths[0]])
      await settle()
      expect(useAppStore.getState().openFiles[0].externalMutation, `dirty=${dirty}`).toBeFalsy()
      watches.sync(new Map(), [])
      await settle()
    }
  })

  it('cancels pending timers on dispose and verifies baselines cleanly on remount', async () => {
    const path = '/outside/remount.md'
    const before = io.read()
    openFiles([path], [path])
    watches.dispose()
    await settle()
    expect(io.delta(before).rpc).toBe(0)

    const handler = buildEditorExternalWatchEventHandler(() => [])
    watches = new VisibleFileWatches(handler.reconcileFileWatch)
    try {
      useAppStore.getState().setLastKnownDiskSignature(path, getDiskBaselineSignature('text'))
      reloads = []
      readFile.mockClear()
      syncWatches()
      await settle()
      expect(readFile).toHaveBeenCalledTimes(1)
      expect(reloads).toEqual([])
    } finally {
      handler.dispose()
    }
  })

  it('releases every watch after the delay when the workspace no longer shows the file', async () => {
    const path = '/outside/a.md'
    openFiles([path], [path])
    await settle()
    const before = io.read()
    useAppStore.setState({ activeWorktreeId: null })
    syncWatches()
    expect(io.delta(before).rpc).toBe(0)
    await vi.advanceTimersByTimeAsync(VISIBLE_FILE_WATCH_DELAY_MS)
    expect(io.delta(before).rpc).toBe(1)
    expect(selectVisibleFileWatchTargets(useAppStore.getState(), () => false, 0).size).toBe(0)
  })

  it('reuses the notification lookup across 4 panel callers at scale instead of rebuilding per panel', async () => {
    for (const size of [100, 1000]) {
      useAppStore.setState(initial, true)
      const paths = Array.from({ length: size }, (_, index) => `/outside/panel-${index}.md`)
      openFiles(paths, [paths[0]])
      await settle()

      let storeWorktreeReads = 0
      const countedStoreFiles = useAppStore.getState().openFiles.map((file) => {
        const worktreeId = file.worktreeId
        return Object.defineProperty({ ...file }, 'worktreeId', {
          get: () => {
            storeWorktreeReads += 1
            return worktreeId
          },
          enumerable: true
        })
      })
      let panelWorktreeReads = 0
      const countedPanelFiles = countedStoreFiles.map((file) => {
        const worktreeId = file.worktreeId
        return Object.defineProperty({ ...file }, 'worktreeId', {
          get: () => {
            panelWorktreeReads += 1
            return worktreeId
          },
          enumerable: true
        })
      })
      useAppStore.setState({ openFiles: countedStoreFiles })

      let capturedDetail: EditorPathMutationTarget | undefined
      const capture = (event: Event): void => {
        capturedDetail = (event as CustomEvent<EditorPathMutationTarget>).detail
      }
      window.addEventListener(ORCA_EDITOR_EXTERNAL_FILE_CHANGE_EVENT, capture)
      try {
        listener?.({ filePath: paths[0], kind: 'update', snapshot: bound('fan-out') })
        await settle()
      } finally {
        window.removeEventListener(ORCA_EDITOR_EXTERNAL_FILE_CHANGE_EVENT, capture)
      }
      expect(capturedDetail?.indexedOpenFiles, `at size ${size}`).toBeDefined()

      const state = useAppStore.getState()
      storeWorktreeReads = 0
      panelWorktreeReads = 0

      // 4 panels sharing storeFiles: reuses reconcile's WeakMap entry (0 new lookup builds).
      for (let panel = 0; panel < 4; panel += 1) {
        expect(
          [...externalChangeRecordViewIds(state, state.openFiles, capturedDetail!)],
          `same array panel ${panel} at size ${size}`
        ).toEqual([paths[0]])
      }
      expect(storeWorktreeReads / size, `same-array lookup builds at size ${size}`).toBe(0)

      // 4 panels holding a distinct committed panelFiles array: 1 lookup build total across all 4 panels.
      for (let panel = 0; panel < 4; panel += 1) {
        expect(
          [...externalChangeRecordViewIds(state, countedPanelFiles, capturedDetail!)],
          `distinct array panel ${panel} at size ${size}`
        ).toEqual([paths[0]])
      }
      expect(
        {
          storeBuilds: storeWorktreeReads / size,
          panelBuilds: panelWorktreeReads / size
        },
        `distinct-array lookup builds at size ${size}`
      ).toEqual({ storeBuilds: 0, panelBuilds: 1 })

      watches.sync(new Map(), [])
      await settle()
    }
  })

  it('reloads once when a write lands during the delay before the tab stamps its first baseline', async () => {
    const path = '/outside/a.md'
    openFiles([path], [path])
    await vi.advanceTimersByTimeAsync(100)
    disk.set(path, bound('written'))
    listener?.({ filePath: path, kind: 'update', snapshot: bound('written') })
    readFile.mockResolvedValue({ content: 'new', isBinary: false })
    await settle()
    expect({ reloads, reads: readFile.mock.calls.length }).toEqual({ reloads: [], reads: 0 })
    useAppStore.getState().setLastKnownDiskSignature(path, getDiskBaselineSignature('old'))
    await settle()
    expect({ reloads, reads: readFile.mock.calls.length }).toEqual({ reloads: [[path]], reads: 1 })
  })

  it('ignores file events for a closed tab pending flush so reopening does not reload again', async () => {
    const paths = ['/outside/a.md', '/outside/b.md']
    openFiles(paths, [paths[0]])
    useAppStore.getState().setLastKnownDiskSignature(paths[0], getDiskBaselineSignature('text'))
    await settle()
    reloads = []
    openFiles([paths[1]], [paths[1]])
    disk.set(paths[0], bound('s1'))
    listener?.({ filePath: paths[0], kind: 'update', snapshot: bound('s1') })
    await settle()
    expect(reloads).toEqual([])
    disk.set(paths[0], bound('s2'))
    openFiles(paths, [paths[0]])
    useAppStore.getState().setLastKnownDiskSignature(paths[0], getDiskBaselineSignature('text'))
    readFile.mockClear()
    await settle()
    expect({ reloads, reads: readFile.mock.calls.length }).toEqual({ reloads: [], reads: 1 })
  })

  it('keeps never-loaded tabs at zero reads and reloads across N and 10N rapid shows and releases store listeners', async () => {
    let liveListeners = 0
    const track =
      <A extends unknown[]>(orig: (...args: A) => () => void) =>
      (...args: A): (() => void) => {
        liveListeners += 1
        const stop = orig(...args)
        let active = true
        return () => {
          if (active) {
            active = false
            liveListeners -= 1
          }
          stop()
        }
      }
    const origSubscribeKeys = useAppStore.subscribeKeys
    const origSubscribe = useAppStore.subscribe
    const spies = [
      vi.spyOn(useAppStore, 'subscribeKeys').mockImplementation(track(origSubscribeKeys)),
      vi.spyOn(useAppStore, 'subscribe').mockImplementation(track(origSubscribe))
    ]
    try {
      for (const size of [10, 100]) {
        useAppStore.setState(initial, true)
        const start = liveListeners
        const paths = Array.from({ length: size + 1 }, (_, index) => `/outside/never-${index}.md`)
        openFiles(paths, [paths[0]])
        for (let index = 1; index <= size; index += 1) {
          await vi.advanceTimersByTimeAsync(100)
          show([paths[index]])
        }
        expect(liveListeners, `rapid shows at size ${size}`).toBe(start)
        await settle()
        expect(
          { reloads: reloads.length, diskReads: readFile.mock.calls.length, liveListeners },
          `settled at size ${size}`
        ).toEqual({ reloads: 0, diskReads: 0, liveListeners: start + 1 })
        watches.sync(new Map(), [])
        await settle()
        expect(liveListeners, `after release at size ${size}`).toBe(start)
        show([paths[0]])
        await settle()
        watches.dispose()
        expect(liveListeners, `after dispose at size ${size}`).toBe(start)
        const handler = buildEditorExternalWatchEventHandler(() => [])
        dispose()
        dispose = handler.dispose
        watches = new VisibleFileWatches(handler.reconcileFileWatch)
      }
    } finally {
      spies.forEach((spy) => spy.mockRestore())
    }
  })

  it('reuses cached openFileIndex with zero O(N) scans when openFiles updates while one tab awaits', async () => {
    let fileReads = 0
    let listenerCalls = 0
    let listenerReads = 0
    const origSubscribeKeys = useAppStore.subscribeKeys
    const spy = vi.spyOn(useAppStore, 'subscribeKeys').mockImplementation((keys, fn) =>
      origSubscribeKeys(keys, (state, prev) => {
        const before = fileReads
        listenerCalls += 1
        fn(state, prev)
        listenerReads += fileReads - before
      })
    )
    try {
      const paths = Array.from({ length: 1000 }, (_, index) => `/outside/await-${index}.md`)
      openFiles(paths, [paths[0]])
      await settle()
      const nextOpenFiles = new Proxy(
        useAppStore.getState().openFiles.map((file) => ({ ...file })),
        {
          get(target, key, receiver) {
            fileReads += typeof key === 'string' && /^\d+$/.test(key) ? 1 : 0
            return Reflect.get(target, key, receiver)
          }
        }
      )
      selectVisibleFileWatchTargets(
        { ...useAppStore.getState(), openFiles: nextOpenFiles },
        () => false,
        0
      )
      expect(fileReads).toBe(1000)
      listenerCalls = 0
      listenerReads = 0
      useAppStore.setState({ openFiles: nextOpenFiles })
      expect({ listenerCalls, listenerReads, reloads, reads: readFile.mock.calls.length }).toEqual({
        listenerCalls: 1,
        listenerReads: 0,
        reloads: [],
        reads: 0
      })
    } finally {
      spy.mockRestore()
    }
  })
})
