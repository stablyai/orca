// @vitest-environment happy-dom
// Guards #69640: only on-screen files outside the workspace watch get a file watch, and showing one reloads it only when it changed.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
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

const delay = VISIBLE_FILE_WATCH_DELAY_MS
const WS = 'R1::/repo'
const [NFC, NFD] = ['/outside/\u00e9.md', '/outside/e\u0301.md']
const store = () => useAppStore.getState()
const initial = store()
const io = countIo()
const readFile = vi.hoisted(() => vi.fn(async () => ({ content: 'text', isBinary: false })))
vi.mock('@/runtime/files/reads/runtime-file-read-client', () => ({
  readRuntimeFileContent: readFile
}))
const disk = new Map<string, FileWatchSnapshot>()
const watched = new Map<string, string>()
let listener: ((payload: FileChangedPayload) => void) | undefined
let reloads: string[][] = []
let watches: VisibleFileWatches
let handler: ReturnType<typeof buildEditorExternalWatchEventHandler>
let deferAnswers = false
let pendingAnswers: (() => void)[] = []
let watchStatus: 'watching' | 'unsupported' = 'watching'

const bound = (stamp: string, identity = 'ino-1') => ({ state: 'bound' as const, identity, stamp })
const fsApi: FileWatchApi = {
  watchFile: io.wrap('rpc', async ({ id, filePath }) => {
    watched.set(id, filePath)
    if (deferAnswers) {
      await new Promise<void>((r) => pendingAnswers.push(r))
    }
    return { status: watchStatus, snapshot: disk.get(filePath) ?? bound('initial') }
  }),
  unwatchFile: io.wrap('rpc', async (id) => void watched.delete(id)),
  onFileChanged: (cb) => ((listener = cb), () => (listener = undefined))
}
const eventDetail = (e: Event): EditorPathMutationTarget | undefined =>
  e instanceof CustomEvent ? e.detail : undefined
const onReload = (e: Event) => {
  const d = eventDetail(e)
  if (d) {
    reloads.push(getOpenFilesForExternalFileChange(store().openFiles, d).map((f) => f.filePath))
  }
}
const tab = (id: string, groupId: string, entityId: string, worktreeId = WS): Tab => ({
  id,
  entityId,
  groupId,
  worktreeId,
  contentType: 'editor',
  label: id,
  customLabel: null,
  color: null,
  sortOrder: 0,
  createdAt: 0
})
const fileRecord = (filePath: string, extra: Partial<OpenFile> = {}): OpenFile => ({
  id: filePath,
  filePath,
  relativePath: filePath,
  worktreeId: WS,
  language: 'markdown',
  isDirty: false,
  mode: 'edit',
  ...extra
})
const openRecords = (files: OpenFile[], shownIds: string[]) => {
  useAppStore.setState({
    repos: [{ id: 'R1', path: '/repo', displayName: 'R1', badgeColor: '#000', addedAt: 0 }],
    worktreesByRepo: { R1: [makeWorktree({ id: WS, repoId: 'R1', path: '/repo' })] },
    activeWorktreeId: WS,
    openFiles: files,
    unifiedTabsByWorktree: {
      [WS]: shownIds.flatMap((_, g) => files.map((f) => tab(`g${g}:${f.id}`, `g${g}`, f.id)))
    }
  })
  show(shownIds)
}
const openFiles = (paths: string[], shown: string[]) =>
  openRecords(
    paths.map((p) => fileRecord(p)),
    shown
  )
const show = (shownIds: string[]) => {
  useAppStore.setState({
    groupsByWorktree: {
      [WS]: shownIds.map((id, g) => ({
        id: `g${g}`,
        worktreeId: WS,
        activeTabId: `g${g}:${id}`,
        tabOrder: []
      }))
    }
  })
  syncWatches()
}
const selectTargets = (s = store()) => selectVisibleFileWatchTargets(s, () => false, 0)
const syncWatches = () => watches.sync(selectTargets(), store().openFiles)
const mountWatches = () => {
  handler = buildEditorExternalWatchEventHandler(() => [])
  watches = new VisibleFileWatches(handler.reconcileFileWatch)
}
const remount = (resetStore = false) => {
  watches.dispose()
  handler.dispose()
  if (resetStore) {
    useAppStore.setState(initial, true)
    reset()
  }
  mountWatches()
}
const countIndex = <T>(items: T[]) => {
  let n = 0
  const proxy = new Proxy(items, {
    get: (t, k, r) => (
      (n += typeof k === 'string' && /^\d+$/.test(k) ? 1 : 0),
      Reflect.get(t, k, r)
    )
  })
  return { items: proxy, read: () => n, reset: () => (n = 0) }
}
const countProp = <T extends object, K extends keyof T>(rows: T[], prop: K) => {
  let n = 0
  const wrapped = rows.map((row) =>
    Object.defineProperty({ ...row }, prop, { get: () => ((n += 1), row[prop]), enumerable: true })
  )
  return { rows: wrapped, read: () => n, reset: () => (n = 0) }
}
const settle = async (ms = 1_000): Promise<void> => void (await vi.advanceTimersByTimeAsync(ms))
const showSettle = (ids: string[]) => (show(ids), settle())
const emit = (filePath: string, kind: 'update' | 'delete', snapshot: FileWatchSnapshot) =>
  listener?.({ filePath, kind, snapshot })
const reads = () => readFile.mock.calls.length
const reset = () => ((reloads = []), readFile.mockClear())
const flushPending = () => ((deferAnswers = false), pendingAnswers.splice(0).forEach((r) => r()))
const clearWatches = () => (watches.sync(new Map(), []), settle())
const stamp = (path: string, text: string) =>
  store().setLastKnownDiskSignature(path, getDiskBaselineSignature(text))
const range = (n: number, prefix = 'f') =>
  Array.from({ length: n }, (_, i) => `/outside/${prefix}${i}.md`)

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 (X11; Linux x86_64)' })
  Reflect.set(window, 'api', { fs: fsApi })
  window.addEventListener(ORCA_EDITOR_EXTERNAL_FILE_CHANGE_EVENT, onReload)
  mountWatches()
  reloads = []
  ;[disk, watched].forEach((m) => m.clear())
  deferAnswers = false
  pendingAnswers = []
  watchStatus = 'watching'
  readFile.mockReset().mockResolvedValue({ content: 'text', isBinary: false })
})

afterEach(() => {
  flushPending()
  watches.dispose()
  handler.dispose()
  window.removeEventListener(ORCA_EDITOR_EXTERNAL_FILE_CHANGE_EVENT, onReload)
  useAppStore.setState(initial, true)
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('visible file watches', () => {
  it('coalesces rapid shows across N open files and watches only the settled file at scale', async () => {
    await expectIoAtScale(
      (size) => range(size + 1, 'rapid-'),
      async (paths, size) => {
        const before = io.read()
        openFiles(paths, [paths[0]])
        for (let i = 1; i <= size; i += 1) {
          await settle(100)
          show([paths[i]])
        }
        expect(io.delta(before).rpc, `during ${size} rapid switches`).toBe(0)
        await settle(delay)
      },
      { n: 100, ceiling: { fs: 0, rpc: 1, sql: 0 }, io, cleanup: clearWatches }
    )
  })

  it('re-selects on a tab switch without walking open files, other workspaces, or unsubscribed fields', () => {
    const subscribed = new Set<PropertyKey>([
      ...workspaceOwnerKeys,
      ...'openFiles groupsByWorktree unifiedTabsByWorktree floatingWorkspacePanelOpen floatingWorkspaceEnabledForWindow'.split(
        ' '
      )
    ])
    for (const size of [200, 2000]) {
      const paths = range(size + 1)
      openFiles(paths, [paths[0]])
      const otherTabs = countProp(
        Array.from({ length: size }, (_, i) => tab(`o${i}`, 'o', `/other/f${i}.md`, 'R1::/other')),
        'id'
      )
      useAppStore.setState({
        unifiedTabsByWorktree: { ...store().unifiedTabsByWorktree, 'R1::/other': otherTabs.rows }
      })
      const counted = countIndex(store().openFiles)
      const unsubscribed = new Set<PropertyKey>()
      let coverage = 0
      const select = () =>
        selectVisibleFileWatchTargets(
          new Proxy(
            { ...store(), openFiles: counted.items },
            { get: (t, k, r) => (!subscribed.has(k) && unsubscribed.add(k), Reflect.get(t, k, r)) }
          ),
          () => ((coverage += 1), false),
          0
        ).size
      expect(select()).toBe(1)
      store().activateTab(`g0:${paths[1]}`, { worktreeId: WS })
      counted.reset()
      otherTabs.reset()
      coverage = 0
      expect(select()).toBe(1)
      expect([counted.read(), otherTabs.read(), coverage, [...unsubscribed]], `at ${size}`).toEqual(
        [0, 0, 1, []]
      )
      watches.sync(new Map(), [])
    }
  })

  it('catches up a baselined re-shown file by checking only that file, reloading only when disk changed', async () => {
    for (const size of [1, 1000]) {
      useAppStore.setState(initial, true)
      // Linux keeps NFC and NFD spellings distinct; unsaved edits in the NFD sibling must not block reload.
      const paths = [NFC, NFD, ...range(size)]
      deferAnswers = true
      openFiles(paths, [paths[0]])
      store().markFileDirty(paths[1], true)
      await settle(delay)
      show([paths[2]])
      await settle(delay)
      flushPending()
      await settle()
      stamp(paths[0], 'text')
      const counted = countIndex(store().openFiles)
      useAppStore.setState({ openFiles: counted.items })
      syncWatches()
      await settle()
      counted.reset()
      reset()
      await showSettle([paths[0]])
      expect([counted.read(), reloads.length, reads()], `at ${size}`).toEqual([0, 0, 1])

      remount(true)
      openFiles(paths, [paths[0]])
      stamp(paths[0], 'before')
      store().markFileDirty(paths[1], true)
      await showSettle([paths[2]])
      disk.set(paths[0], bound('written while hidden'))
      reloads = []
      await showSettle([paths[0]])
      expect(reloads, `changed at ${size}`).toEqual([[paths[0]]])
      await clearWatches()
    }
    remount(true)
    openFiles(['/outside/a.md', '/outside/b.md'], ['/outside/a.md'])
    stamp('/outside/a.md', 'before')
    readFile.mockRejectedValueOnce(new Error('EACCES'))
    reset()
    await settle()
    expect([reads(), reloads]).toEqual([1, []])

    remount(true)
    openFiles([NFC, NFD], [NFC])
    const [t] = selectTargets().values()
    show([])
    const send = (kind: 'delete' | 'update', p: string) =>
      handler.reconcileFileWatch(
        { worktreePath: '/outside', events: [{ kind, absolutePath: p }] },
        { ...t, documentPath: p }
      )
    send('delete', NFC)
    send('update', NFD)
    await settle()
    send('update', NFD)
    await settle()
    expect(store().openFiles.map((f) => f.externalMutation)).toEqual(['deleted', undefined])
  })

  it('leaves an unbaselined file alone on first show, then reloads it only when its snapshot changed', async () => {
    const paths = range(201)
    openFiles(paths, [paths[0]])
    await settle()
    expect([reloads, reads()]).toEqual([[], 0])

    let before = io.read()
    useAppStore.setState({ openFiles: [...store().openFiles] })
    syncWatches()
    await settle()
    expect(io.delta(before).rpc).toBe(0)

    await showSettle([paths[1]])
    reloads = []
    before = io.read()
    await showSettle([paths[0]])
    expect([io.delta(before).rpc, reloads, reads()]).toEqual([2, [], 0])

    disk.set(paths[1], bound('written while hidden'))
    await showSettle([paths[1]])
    expect([reloads, reads()]).toEqual([[[paths[1]]], 0])
  })

  it('keeps unbaselined dirty tabs clean on unanswered re-show, and flags writes before the watch answers', async () => {
    const paths = ['/outside/a.md', '/outside/b.md']
    openFiles(paths, [paths[0]])
    store().markFileDirty(paths[0], true)
    await showSettle([paths[1]])
    await showSettle([paths[0]])
    expect(store().openFiles[0].externalMutation).toBeFalsy()

    await showSettle([paths[1]])
    disk.set(paths[0], bound('write'))
    deferAnswers = true
    show([paths[0]])
    await settle(delay)
    emit(paths[0], 'update', bound('write'))
    flushPending()
    await settle()
    expect(store().openFiles[0].externalMutation).toBe('changed')
  })

  it('reloads once per write and atomic save with one watch for two splits, and clears deleted marks', async () => {
    const path = '/outside/notes.md'
    const before = io.read()
    openFiles([path], [path, path])
    await settle()
    expect(io.delta(before).rpc).toBe(1)
    reloads = []
    for (const snap of [bound('write'), bound('save', 'ino-2'), bound('save', 'ino-3')]) {
      emit(path, 'update', snap)
      await settle()
    }
    expect(reloads).toEqual([[path], [path], [path]])

    reloads = []
    emit(path, 'delete', { state: 'missing' })
    await settle()
    expect(store().openFiles[0].externalMutation).toBe('deleted')
    emit(path, 'update', bound('back', 'ino-9'))
    await settle()
    expect([store().openFiles[0].externalMutation, reloads]).toEqual([undefined, [[path]]])

    for (const dirty of [false, true]) {
      useAppStore.setState(initial, true)
      openFiles(['/outside/a.md', '/outside/b.md'], ['/outside/a.md'])
      await showSettle(['/outside/b.md'])
      store().markFileDirty('/outside/a.md', dirty)
      stamp('/outside/a.md', 'text')
      store().setExternalMutation('/outside/a.md', 'deleted')
      await showSettle(['/outside/a.md'])
      expect(store().openFiles[0].externalMutation, `dirty=${dirty}`).toBeFalsy()
      await clearWatches()
    }
  })

  it('keeps watches armed across brief hides, cancels on dispose, verifies on remount, and releases after delay', async () => {
    const paths = ['/outside/a.md', '/outside/b.md']
    let before = io.read()
    openFiles(paths, [paths[0]])
    watches.dispose()
    await settle()
    expect(io.delta(before).rpc).toBe(0)

    remount()
    stamp(paths[0], 'text')
    reset()
    syncWatches()
    await settle()
    expect([reads(), reloads]).toEqual([1, []])

    before = io.read()
    show([paths[1]])
    await settle(delay - 50)
    await showSettle([paths[0]])
    expect(io.delta(before).rpc).toBe(0)

    useAppStore.setState({ activeWorktreeId: null })
    syncWatches()
    expect(io.delta(before).rpc).toBe(0)
    await settle(delay)
    expect(io.delta(before).rpc).toBe(1)
    expect(selectTargets().size).toBe(0)

    remount(true)
    watchStatus = 'unsupported'
    openFiles(paths, [paths[0]])
    await settle()
    before = io.read()
    show([paths[1]])
    await settle(100)
    disk.set(paths[0], bound('changed'))
    await showSettle([paths[0]])
    expect([reloads, io.delta(before).rpc]).toEqual([[[paths[0]]], 1])
  })

  it('reuses the notification lookup across 4 panel callers at scale instead of rebuilding per panel', async () => {
    for (const size of [100, 1000]) {
      useAppStore.setState(initial, true)
      const paths = range(size, 'panel-')
      openFiles(paths, [paths[0]])
      await settle()
      const [storeRows, panelRows] = [
        countProp(store().openFiles, 'worktreeId'),
        countProp(store().openFiles, 'worktreeId')
      ]
      useAppStore.setState({ openFiles: storeRows.rows })
      let detail: EditorPathMutationTarget | undefined
      const capture = (e: Event) => void (detail = eventDetail(e))
      window.addEventListener(ORCA_EDITOR_EXTERNAL_FILE_CHANGE_EVENT, capture)
      emit(paths[0], 'update', bound('fan-out'))
      await settle()
      window.removeEventListener(ORCA_EDITOR_EXTERNAL_FILE_CHANGE_EVENT, capture)
      expect(detail?.indexedOpenFiles, `at ${size}`).toBeDefined()
      const state = store()
      storeRows.reset()
      panelRows.reset()
      for (let i = 0; i < 4; i += 1) {
        expect([
          [...externalChangeRecordViewIds(state, state.openFiles, detail!)],
          [...externalChangeRecordViewIds(state, panelRows.rows, detail!)]
        ]).toEqual([[paths[0]], [paths[0]]])
      }
      expect([storeRows.read() / size, panelRows.read() / size], `at ${size}`).toEqual([0, 1])
      await clearWatches()
    }
  })

  it('reloads once when a write lands during the delay before the tab stamps its first baseline', async () => {
    const path = '/outside/a.md'
    openFiles([path], [path])
    await settle(100)
    disk.set(path, bound('written'))
    emit(path, 'update', bound('written'))
    readFile.mockResolvedValue({ content: 'new', isBinary: false })
    await settle()
    expect([reloads, reads()]).toEqual([[], 0])
    stamp(path, 'old')
    await settle()
    expect([reloads, reads()]).toEqual([[[path]], 1])
  })

  it('prunes closed tabs on flush so reopening after a within-delay event does not reload again', async () => {
    const paths = ['/outside/a.md', '/outside/b.md']
    openFiles(paths, [paths[0]])
    stamp(paths[0], 'text')
    await settle()
    reloads = []
    openFiles([paths[1]], [paths[1]])
    disk.set(paths[0], bound('s1'))
    emit(paths[0], 'update', bound('s1'))
    await settle()
    expect(reloads).toEqual([])
    disk.set(paths[0], bound('s2'))
    openFiles(paths, [paths[0]])
    stamp(paths[0], 'text')
    readFile.mockClear()
    await settle()
    expect([reloads, reads()]).toEqual([[], 1])
  })

  it('reloads a preview tab when its arming edit tab closes and a write lands during the delay', async () => {
    const p = '/outside/a.md'
    const [edit, other] = [fileRecord(p), fileRecord('/outside/b.md')]
    const preview = fileRecord(p, { id: `markdown-preview::${p}`, mode: 'markdown-preview' })
    openRecords([edit, preview, other], [edit.id, other.id])
    await settle()
    show([edit.id, preview.id])
    reloads = []
    openRecords([preview, other], [preview.id])
    show([other.id])
    disk.set(p, bound('written'))
    emit(p, 'update', bound('written'))
    await showSettle([preview.id])
    expect(reloads).toEqual([[p]])

    remount(true)
    const baselined = { ...preview, lastKnownDiskSignature: getDiskBaselineSignature('stale') }
    openRecords([baselined, edit], [baselined.id, edit.id])
    readFile.mockResolvedValue({ content: 'fresh', isBinary: false })
    await settle()
    expect([reloads, reads()]).toEqual([[], 0])
    const before = io.read()
    openRecords([baselined], [baselined.id])
    await settle()
    expect([reloads, reads(), io.delta(before).rpc]).toEqual([[[p]], 1, 0])
  })

  it('re-acquires watch when representative switches between NFC and NFD spellings', async () => {
    openFiles([NFC, NFD], [NFC, NFD])
    for (const [i, shown] of [[NFC], [NFC, NFD], [NFD, NFC]].entries()) {
      await showSettle(shown)
      const snap = bound(`w${i}`)
      ;[NFC, NFD].forEach((p) => disk.set(p, snap))
      watched.forEach((p) => emit(p, 'update', snap))
      await settle()
    }
    expect(reloads).toEqual([[NFC], [NFD], [NFC]])
  })

  it('keeps never-loaded tabs at zero reads and reloads across N and 10N shows, reuses openFileIndex, and frees listeners', async () => {
    let [live, calls, readsInListener] = [0, 0, 0]
    let counted = countIndex<OpenFile>([])
    const origKeys = useAppStore.subscribeKeys
    const origSub = useAppStore.subscribe
    const track =
      <A extends unknown[]>(orig: (...args: A) => () => void) =>
      (...args: A) => {
        live += 1
        const stop = orig(...args)
        let active = true
        return () => (active && ((active = false), (live -= 1)), stop())
      }
    const spies = [
      vi.spyOn(useAppStore, 'subscribeKeys').mockImplementation(
        track((keys, fn) =>
          origKeys(keys, (s, prev) => {
            const before = counted.read()
            calls += 1
            fn(s, prev)
            readsInListener += counted.read() - before
          })
        )
      ),
      vi.spyOn(useAppStore, 'subscribe').mockImplementation(track(origSub))
    ]
    try {
      for (const size of [10, 100]) {
        useAppStore.setState(initial, true)
        const start = live
        const paths = range(size + 1, 'never-')
        openFiles(paths, [paths[0]])
        for (let i = 1; i <= size; i += 1) {
          await settle(100)
          show([paths[i]])
        }
        expect(live, `rapid shows at ${size}`).toBe(start)

        deferAnswers = true
        show([paths[0]])
        await settle(delay)
        show([paths[1]])
        await settle(delay)
        flushPending()
        await settle()
        reset()
        await showSettle([paths[0]])
        expect([reloads.length, reads(), live], `settled at ${size}`).toEqual([0, 0, start + 1])
        await clearWatches()
        expect(live, `released at ${size}`).toBe(start)
        await showSettle([paths[0]])
        remount()
        expect(live, `disposed at ${size}`).toBe(start)
      }

      useAppStore.setState(initial, true)
      openFiles(range(1000, 'await-'), ['/outside/await-0.md'])
      await settle()
      counted = countIndex(store().openFiles.map((f) => ({ ...f })))
      selectTargets({ ...store(), openFiles: counted.items })
      expect(counted.read()).toBe(1000)
      calls = 0
      readsInListener = 0
      useAppStore.setState({ openFiles: counted.items })
      expect([calls, readsInListener, reloads, reads()]).toEqual([1, 0, [], 0])
    } finally {
      spies.forEach((s) => s.mockRestore())
    }
  })
})
