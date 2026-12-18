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
import { VisibleFileWatches } from './editor-visible-file-watches'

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

const bound = (stamp: string, identity = 'ino-1'): FileWatchSnapshot => ({
  state: 'bound',
  identity,
  stamp
})

const fsApi: FileWatchApi = {
  watchFile: io.wrap('rpc', async ({ filePath }) => ({
    status: 'watching' as const,
    snapshot: disk.get(filePath) ?? bound('initial')
  })),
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
})

afterEach(() => {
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
      { n: 200, ceiling: { fs: 0, rpc: 1, sql: 0 }, io, cleanup: () => watches.sync(new Map(), []) }
    )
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

  it('catches up a re-shown file by checking only that file, whatever the number of open files', async () => {
    for (const size of [1, 1000]) {
      useAppStore.setState(initial, true)
      const paths = Array.from({ length: size + 1 }, (_, index) => `/outside/f${index}.md`)
      openFiles(paths, [paths[0]])
      // Hidden before its first watch answered, so the next show has no snapshot to compare.
      show([paths[1]])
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
    }
  })

  it('leaves a file alone on first show, then reloads it only when it changed', async () => {
    const paths = Array.from({ length: 201 }, (_, index) => `/outside/f${index}.md`)
    openFiles(paths, [paths[0]])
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

  it('reloads a file that changed while hidden when its first watch never answered', async () => {
    // Linux keeps the NFC and NFD spellings as two files; unsaved edits in the other must not hold this reload back.
    const paths = ['/outside/\u00e9.md', '/outside/b.md', '/outside/e\u0301.md']
    openFiles(paths, [paths[0]])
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
    show([paths[0]])
    listener?.({ filePath: paths[0], kind: 'update', snapshot: bound('write') })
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

  it('clears a deleted mark when a re-shown file is back with the same text', async () => {
    const paths = ['/outside/a.md', '/outside/b.md']
    openFiles(paths, [paths[0]])
    show([paths[1]])
    await settle()
    useAppStore.getState().setLastKnownDiskSignature(paths[0], getDiskBaselineSignature('text'))
    useAppStore.getState().setExternalMutation(paths[0], 'deleted')
    show([paths[0]])
    await settle()
    expect(useAppStore.getState().openFiles[0].externalMutation).toBeFalsy()
  })

  it('releases every watch when the workspace no longer shows the file', async () => {
    const path = '/outside/a.md'
    openFiles([path], [path])
    await settle()
    const before = io.read()
    useAppStore.setState({ activeWorktreeId: null })
    syncWatches()
    expect(io.delta(before).rpc).toBe(1)
    expect(selectVisibleFileWatchTargets(useAppStore.getState(), () => false, 0).size).toBe(0)
  })
})
