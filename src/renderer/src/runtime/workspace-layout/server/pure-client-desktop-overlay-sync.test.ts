import { afterEach, describe, expect, it, vi } from 'vitest'
import { toRuntimeExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { browserPageNote } from '@/store/workspace-layout/frames/testing/browser-page-note.test-fixture'
import type { BrowserPage } from '../../../../../shared/browser/workspaces/browser-workspace-types'
import type { PureClientDesktopOverlayPatch } from '../../../../../shared/workspace-session/pure-client-desktop-overlay'
import type { AppState } from '@/store/types'
import { pureClientDraftTabKey } from '../../../../../shared/workspace-session/pure-client-desktop-overlay'
import type { PersistedOpenFile } from '../../../../../shared/workspace-session/workspace-session-state-types'
import { getDefaultWorkspaceSession } from '#shared/orca-profiles/constants'
import { createTestStore } from '@/store/testing/app-store-test-fixture'
import { createShutdownCheckpointPersist } from '@/app-shell/shutdown/shutdown-checkpoint-persist'
import { AcknowledgedWorkspaceSessionEntries } from '@/lib/workspace/persistence/workspace-session-acknowledged-entries'
import { fetchWorkspaceSessionWithRuntimeHostOwners } from '@/lib/workspace/persistence/workspace-session-host-hydration'
import { subscribeWorkspaceSessionHostWrites } from '@/lib/workspace/persistence/workspace-session-host-write-subscriber'
import {
  isColdStartFrozenPureClientEnv,
  isPureClientPartitionFrozenHost,
  setPureClientPartitionFrozen
} from '../../web-session-tabs-sync/frame-drawn/frame-drawn-server-workspace-set'
import { recoveredDraftPatches } from './pure-client-desktop-overlay-diff'
import { createPureClientDesktopOverlaySync } from './pure-client-desktop-overlay-sync'
import { createPureClientFreezeController } from './pure-client-freeze-controller'
import {
  flushPureClientDesktopOverlays,
  installFrozenPureClientOverlayOwner
} from './pure-client-overlay-flush'

const ENV_ID = 'env-overlay-sync'
const HOST_ID = toRuntimeExecutionHostId(ENV_ID)
const REPO_ID = 'repo-remote'
const WORKTREE_ID = `${REPO_ID}::/srv/ws-1`
const BROWSER_TAB_ID = 'browser-tab-1'
const PAGE_ID = 'page-1'

function makeBaseState(): AppState {
  const page: BrowserPage = {
    id: PAGE_ID,
    workspaceId: BROWSER_TAB_ID,
    worktreeId: WORKTREE_ID,
    url: 'https://example.com',
    title: 'Example',
    loading: false,
    faviconUrl: null,
    canGoBack: false,
    canGoForward: false,
    loadError: null,
    createdAt: 1,
    browserRuntimeEnvironmentId: null
  }
  const partial: Partial<AppState> = {
    repos: [
      {
        id: REPO_ID,
        path: '/srv/repo',
        displayName: 'repo',
        badgeColor: '#000',
        addedAt: 0,
        executionHostId: HOST_ID
      }
    ],
    worktreesByRepo: {
      [REPO_ID]: [
        {
          id: WORKTREE_ID,
          repoId: REPO_ID,
          hostId: HOST_ID,
          path: '/srv/ws-1',
          head: 'abc123',
          branch: 'refs/heads/main',
          isBare: false,
          isMainWorktree: false,
          displayName: 'ws-1',
          comment: '',
          linkedIssue: null,
          linkedLinearIssue: null,
          linkedPR: null,
          isArchived: false,
          isUnread: false,
          isPinned: false,
          sortOrder: 0,
          lastActivityAt: 0
        }
      ]
    },
    detectedWorktreesByRepo: {},
    folderWorkspaces: [],
    projectGroups: [],
    openFiles: [],
    editorDrafts: {},
    strandedEditorDrafts: {},
    browserTabsByWorktree: {},
    browserPagesByWorkspace: { [BROWSER_TAB_ID]: [page] },
    remoteBrowserPageHandlesByPageId: {},
    browserAnnotationsByPageId: {}
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture supplies every AppState field read by createPureClientDesktopOverlaySync
  return partial as AppState
}

describe('createPureClientDesktopOverlaySync', () => {
  it('keeps an unsaved text no tab shows until another tab holds it', () => {
    const FILE = '/srv/ws-1/a.txt'
    const KEY = pureClientDraftTabKey(WORKTREE_ID, FILE)
    const stranded: PersistedOpenFile = {
      filePath: FILE,
      relativePath: 'a.txt',
      worktreeId: WORKTREE_ID,
      language: 'plaintext',
      runtimeEnvironmentId: ENV_ID,
      dirtyDraftContent: 'stranded'
    }
    const state: AppState = {
      ...makeBaseState(),
      openFiles: [{ ...stranded, id: FILE, mode: 'edit', isDirty: true }],
      editorDrafts: { [FILE]: 'in the tab' },
      strandedEditorDrafts: { [WORKTREE_ID]: [stranded] }
    }
    const patches: PureClientDesktopOverlayPatch[] = []
    createPureClientDesktopOverlaySync(ENV_ID, {
      debounceMs: 0,
      sendPatch: (_envId, patch) => patches.push(patch)
    }).sync(state, true)
    expect(patches[0]?.draftsSet?.[KEY]).toMatchObject({
      dirtyDraftContent: 'in the tab',
      strandedDrafts: [{ dirtyDraftContent: 'stranded' }]
    })

    const after = { ...state, strandedEditorDrafts: {} }
    const kept = recoveredDraftPatches(after, [stranded]).get(ENV_ID)?.draftsSet?.[KEY]
    expect(kept?.dirtyDraftContent).toBe('in the tab')
    expect(kept).not.toHaveProperty('strandedDrafts')
    expect(
      recoveredDraftPatches({ ...after, openFiles: [] }, [stranded]).get(ENV_ID)
    ).toMatchObject({
      draftsRemove: [KEY],
      draftsEnded: [KEY],
      draftsRecovered: { [KEY]: ['stranded'] }
    })
    const other = { ...stranded, dirtyDraftContent: 'still waiting' }
    const waiting = { ...after, openFiles: [], strandedEditorDrafts: { [WORKTREE_ID]: [other] } }
    expect(recoveredDraftPatches(waiting, [stranded]).get(ENV_ID)?.draftsSet?.[KEY]).toMatchObject({
      dirtyDraftContent: 'still waiting',
      waiting: true
    })
    expect(kept).not.toHaveProperty('waiting')
  })

  it('tells a text saved or discarded here from one that left with its tab', () => {
    const FILE = '/srv/ws-1/a.txt'
    const KEY = pureClientDraftTabKey(WORKTREE_ID, FILE)
    const file: AppState['openFiles'][number] = {
      id: FILE,
      filePath: FILE,
      relativePath: 'a.txt',
      worktreeId: WORKTREE_ID,
      language: 'plaintext',
      runtimeEnvironmentId: ENV_ID,
      mode: 'edit',
      isDirty: true
    }
    const base = makeBaseState()
    const unsaved = { ...base, openFiles: [file], editorDrafts: { [FILE]: 'typed' } }
    const clean = { ...base, openFiles: [{ ...file, isDirty: false }] }
    const sentAfter = (...changes: AppState[]) => {
      const patches: PureClientDesktopOverlayPatch[] = []
      const overlaySync = createPureClientDesktopOverlaySync(ENV_ID, {
        sendPatch: (_envId, patch) => patches.push(patch)
      })
      overlaySync.sync(unsaved, true)
      changes.forEach((state) => overlaySync.sync(state))
      const atOnce = patches[1]
      overlaySync.flush(changes.at(-1)!)
      overlaySync.dispose()
      return { atOnce, beforeLast: patches.at(-2), last: patches.at(-1) }
    }
    expect(sentAfter(base)).toMatchObject({ atOnce: undefined, last: { draftsRemove: [KEY] } })
    // The window may close with the tab, so it cannot wait.
    const ended = { draftsRemove: [KEY], draftsEnded: [KEY] }
    expect(sentAfter(clean, base)).toMatchObject({ atOnce: ended, last: ended })
    // Main may have handed this window a text that ended before the first send of it.
    const cleanAgain = { ...clean, openFiles: [...clean.openFiles] }
    const handed = {
      ...unsaved,
      frameEditorDraftsByFileId: {
        [FILE]: { draft: { dirtyDraftContent: 'typed' }, locallyEdited: false }
      }
    }
    expect(sentAfter(clean, handed, cleanAgain).last).toMatchObject(ended)
    // Main's stored text is not this window's to end or replace when it typed over a clean copy.
    expect(sentAfter(clean, unsaved, cleanAgain)).toMatchObject({
      beforeLast: { draftsSet: { [KEY]: { startedHere: true } } },
      last: ended
    })
    expect(sentAfter(clean, handed).last?.draftsSet?.[KEY]).not.toHaveProperty('startedHere')
    expect(sentAfter(clean, unsaved).last?.draftsSet?.[KEY]).toMatchObject({ startedHere: true })
  })

  it('lets only the main window forget the stored texts of files it starts with clean', () => {
    const FILE = '/srv/ws-1/a.txt'
    const state: AppState = {
      ...makeBaseState(),
      openFiles: [
        {
          id: FILE,
          filePath: FILE,
          relativePath: 'a.txt',
          worktreeId: WORKTREE_ID,
          language: 'plaintext',
          runtimeEnvironmentId: ENV_ID,
          mode: 'edit',
          isDirty: false
        }
      ]
    }
    const removedBy = (windowKey: string): readonly string[] | undefined => {
      vi.stubGlobal('window', { api: { ownership: { windowKey } } })
      const patches: PureClientDesktopOverlayPatch[] = []
      createPureClientDesktopOverlaySync(ENV_ID, {
        sendPatch: (_envId, patch) => patches.push(patch)
      }).sync(state, true)
      vi.unstubAllGlobals()
      return patches[0]?.draftsRemove
    }
    expect(removedBy('main')).toEqual([pureClientDraftTabKey(WORKTREE_ID, FILE)])
    expect(removedBy('pop-out')).toBeUndefined()
  })

  it('remembers across a restart that a draft came with a move', () => {
    const FILE = '/srv/ws-1/a.txt'
    const file = {
      filePath: FILE,
      relativePath: 'a.txt',
      worktreeId: WORKTREE_ID,
      language: 'plaintext',
      runtimeEnvironmentId: ENV_ID,
      fromProjectMove: true as const
    }
    const patches: PureClientDesktopOverlayPatch[] = []
    createPureClientDesktopOverlaySync(ENV_ID, {
      debounceMs: 0,
      sendPatch: (_envId, patch) => patches.push(patch)
    }).sync(
      {
        ...makeBaseState(),
        openFiles: [{ ...file, id: FILE, mode: 'edit', isDirty: true }],
        editorDrafts: { [FILE]: 'moved' }
      },
      true
    )
    expect(patches[0]?.draftsSet?.[pureClientDraftTabKey(WORKTREE_ID, FILE)]).toMatchObject({
      dirtyDraftContent: 'moved',
      fromProjectMove: true
    })
  })

  it.each(['saved', 'discarded by closing the file'])(
    'reports an edit %s before the delay is over',
    (end) => {
      const FILE = '/srv/ws-1/a.txt'
      const KEY = pureClientDraftTabKey(WORKTREE_ID, FILE)
      const file = {
        id: FILE,
        filePath: FILE,
        relativePath: 'a.txt',
        worktreeId: WORKTREE_ID,
        language: 'plaintext',
        runtimeEnvironmentId: ENV_ID,
        mode: 'edit' as const,
        isDirty: false
      }
      const clean: AppState = { ...makeBaseState(), openFiles: [file], editorDrafts: {} }
      const typed: AppState = {
        ...clean,
        openFiles: [{ ...file, isDirty: true }],
        editorDrafts: { [FILE]: 'typed' }
      }
      const patches: PureClientDesktopOverlayPatch[] = []
      const overlaySync = createPureClientDesktopOverlaySync(ENV_ID, {
        debounceMs: 60_000,
        sendPatch: (_envId, patch) => patches.push(patch)
      })
      overlaySync.sync(clean, true)
      patches.length = 0
      overlaySync.sync(typed)
      // Both drop the draft first; then a save marks the file clean, and a close takes it away.
      overlaySync.sync({ ...typed, editorDrafts: {} })
      overlaySync.flush(end === 'saved' ? clean : { ...clean, openFiles: [] })
      overlaySync.dispose()
      expect(patches[0]?.draftsSet?.[KEY]?.dirtyDraftContent).toBe('typed')
      expect(patches[1]?.draftsRemove).toEqual([KEY])
    }
  )
  it('waits out the delay while files open beside an unsaved one', () => {
    const open = (id: string, isDirty: boolean) => ({
      id,
      filePath: id,
      relativePath: id,
      worktreeId: WORKTREE_ID,
      language: 'plaintext',
      runtimeEnvironmentId: ENV_ID,
      mode: 'edit' as const,
      isDirty
    })
    const typed: AppState = {
      ...makeBaseState(),
      openFiles: [open('/srv/ws-1/a.txt', true)],
      editorDrafts: { '/srv/ws-1/a.txt': 'typed' }
    }
    const patches: PureClientDesktopOverlayPatch[] = []
    const overlaySync = createPureClientDesktopOverlaySync(ENV_ID, {
      debounceMs: 60_000,
      sendPatch: (_envId, patch) => patches.push(patch)
    })
    overlaySync.sync(typed)
    overlaySync.sync({ ...typed, openFiles: [...typed.openFiles, open('/srv/ws-1/b.txt', false)] })
    overlaySync.dispose()
    expect(patches).toEqual([])
  })

  it('syncs browser annotations on paired-server client-hosted pages and removes them when cleared', () => {
    const remotePage: BrowserPage = {
      id: 'remote-page-1',
      workspaceId: 'remote-btab-1',
      worktreeId: WORKTREE_ID,
      url: 'http://localhost:3000',
      title: 'Dev App',
      loading: false,
      faviconUrl: null,
      canGoBack: false,
      canGoForward: false,
      loadError: null,
      createdAt: 1,
      browserRuntimeEnvironmentId: ENV_ID
    }
    const note = browserPageNote('remote-page-1', 'align header')
    const base = makeBaseState()
    const withNote: AppState = {
      ...base,
      browserPagesByWorkspace: { 'remote-btab-1': [remotePage] },
      remoteBrowserPageHandlesByPageId: {
        'remote-page-1': { environmentId: ENV_ID, remotePageId: 'remote-page-1' }
      },
      browserAnnotationsByPageId: { 'remote-page-1': [note] }
    }
    const patches: PureClientDesktopOverlayPatch[] = []
    const overlaySync = createPureClientDesktopOverlaySync(ENV_ID, {
      debounceMs: 0,
      sendPatch: (_envId, patch) => patches.push(patch)
    })
    overlaySync.sync(withNote, true)
    expect(patches[0]?.browserPagesSet).toBeUndefined()
    expect(patches[0]?.browserAnnotationsSet).toEqual({
      'remote-page-1': { worktreeId: WORKTREE_ID, annotations: [note] }
    })

    overlaySync.sync({ ...withNote, browserAnnotationsByPageId: {} }, true)
    expect(patches[1]?.browserAnnotationsRemove).toEqual(['remote-page-1'])
    overlaySync.dispose()
  })

  it('retries failed annotation sets and removals on the next flush and clears clean pages on initial sync', async () => {
    const remotePage: BrowserPage = {
      id: 'remote-page-2',
      workspaceId: 'remote-btab-2',
      worktreeId: WORKTREE_ID,
      url: 'http://localhost:3000',
      title: 'Dev App',
      loading: false,
      faviconUrl: null,
      canGoBack: false,
      canGoForward: false,
      loadError: null,
      createdAt: 1,
      browserRuntimeEnvironmentId: ENV_ID
    }
    const note = browserPageNote('remote-page-2', 'fix spacing')
    const base = makeBaseState()
    const cleanState: AppState = {
      ...base,
      browserPagesByWorkspace: { 'remote-btab-2': [remotePage] },
      remoteBrowserPageHandlesByPageId: {
        'remote-page-2': { environmentId: ENV_ID, remotePageId: 'remote-page-2' }
      },
      browserAnnotationsByPageId: {}
    }
    const withNote: AppState = {
      ...cleanState,
      browserAnnotationsByPageId: { 'remote-page-2': [note] }
    }

    const patches: PureClientDesktopOverlayPatch[] = []
    let rejectNext = false
    const overlaySync = createPureClientDesktopOverlaySync(ENV_ID, {
      debounceMs: 0,
      sendPatch: (_envId, patch) => {
        patches.push(patch)
        if (rejectNext) {
          rejectNext = false
          return Promise.reject(new Error('transient ipc failure'))
        }
        return Promise.resolve()
      }
    })

    // Initial sync with a clean page emits a removal so pre-freeze clears propagate to main.
    overlaySync.sync(cleanState, true)
    expect(patches[0]?.browserAnnotationsRemove).toEqual(['remote-page-2'])

    // Reject an annotation set, then verify the next flush retries it.
    rejectNext = true
    overlaySync.sync(withNote, true)
    await Promise.resolve()
    overlaySync.flush(withNote)
    expect(patches[2]?.browserAnnotationsSet).toEqual({
      'remote-page-2': { worktreeId: WORKTREE_ID, annotations: [note] }
    })

    // Reject an annotation removal, then verify the next flush retries it.
    rejectNext = true
    overlaySync.sync(cleanState, true)
    await Promise.resolve()
    overlaySync.flush(cleanState)
    expect(patches[4]?.browserAnnotationsRemove).toEqual(['remote-page-2'])

    // Save v1, fail an update to v2, then clear before retry: main still holds v1, so flush must emit removal.
    const noteV2 = browserPageNote('remote-page-2', 'fix spacing v2')
    const withNoteV2: AppState = {
      ...cleanState,
      browserAnnotationsByPageId: { 'remote-page-2': [noteV2] }
    }
    overlaySync.sync(withNote, true)
    await Promise.resolve()
    rejectNext = true
    overlaySync.sync(withNoteV2, true)
    await Promise.resolve()
    overlaySync.flush(cleanState)
    expect(patches.at(-1)?.browserAnnotationsRemove).toEqual(['remote-page-2'])

    // Save v1, fail an update to v2, then workspace leaves renderer state: workspacesGone must preserve v1 in main.
    const withWorkspaceDrawn: AppState = {
      ...withNote,
      groupsByWorktree: {
        [WORKTREE_ID]: [
          {
            id: 'g-1',
            worktreeId: WORKTREE_ID,
            activeTabId: 'remote-btab-2',
            tabOrder: ['remote-btab-2']
          }
        ]
      }
    }
    overlaySync.sync(withWorkspaceDrawn, true)
    await Promise.resolve()
    rejectNext = true
    overlaySync.sync(
      { ...withWorkspaceDrawn, browserAnnotationsByPageId: { 'remote-page-2': [noteV2] } },
      true
    )
    await Promise.resolve()
    const goneState: AppState = {
      ...cleanState,
      browserPagesByWorkspace: {},
      groupsByWorktree: {}
    }
    // Reject the departure removal itself, then verify the retry sends a new patch carrying workspacesGone.
    rejectNext = true
    await overlaySync.flush(goneState)
    const countBeforeRetry = patches.length
    await overlaySync.flush(goneState)
    expect(patches).toHaveLength(countBeforeRetry + 1)
    expect(patches.at(-1)).toMatchObject({
      browserAnnotationsRemove: ['remote-page-2'],
      workspacesGone: [WORKTREE_ID]
    })
    overlaySync.dispose()
  })
})

function setupWindowHost(listPureClientFrozen?: () => Promise<string[]>) {
  const patches: PureClientDesktopOverlayPatch[] = []
  const listeners = new Set<(e: { environmentId: string; frozen: boolean }) => void>()
  const sessionApi = {
    get: async () => getDefaultWorkspaceSession(),
    patch: async () => {},
    patchEntries: async () => ({ status: 'applied' as const }),
    ...(listPureClientFrozen ? { listPureClientFrozen } : {}),
    savePureClientDesktopOverlay: async (_e: string, p: PureClientDesktopOverlayPatch) => (
      patches.push(p),
      true
    ),
    onPureClientFrozenChanged: (cb: (e: { environmentId: string; frozen: boolean }) => void) => (
      listeners.add(cb),
      () => listeners.delete(cb)
    )
  }
  vi.stubGlobal('window', {
    api: { session: sessionApi },
    addEventListener() {},
    removeEventListener() {}
  })
  const store = createTestStore()
  const file = {
    id: '/srv/ws-1/a.txt',
    filePath: '/srv/ws-1/a.txt',
    relativePath: 'a.txt',
    worktreeId: WORKTREE_ID,
    language: 'plaintext',
    mode: 'edit' as const,
    isDirty: true,
    runtimeEnvironmentId: ENV_ID
  }
  const tabKey = pureClientDraftTabKey(WORKTREE_ID, file.filePath)
  const seed = (draft: string, ready = true, hydrated = true) => ({
    ...makeBaseState(),
    workspaceSessionReady: ready,
    hydrationSucceeded: hydrated,
    groupsByWorktree: {
      [WORKTREE_ID]: [
        { id: 'g-1', worktreeId: WORKTREE_ID, activeTabId: file.id, tabOrder: [file.id] }
      ]
    },
    openFiles: [file],
    editorDrafts: { [file.id]: draft }
  })
  return {
    patches,
    sessionApi,
    store,
    file,
    tabKey,
    seed,
    emit: (frozen: boolean) => listeners.forEach((fn) => fn({ environmentId: ENV_ID, frozen }))
  }
}

describe('flushPureClientDesktopOverlays', () => {
  afterEach(() => {
    setPureClientPartitionFrozen(ENV_ID, false)
    vi.unstubAllGlobals()
  })

  it('sends a just typed text at once, before its tab leaves the window', () => {
    const { patches, store, file } = setupWindowHost()
    store.setState({ ...makeBaseState(), workspaceSessionReady: true, hydrationSucceeded: true })
    const stopOwner = installFrozenPureClientOverlayOwner(store)
    const controller = createPureClientFreezeController(ENV_ID, store.getState)
    try {
      controller.settle(true, false)
      patches.length = 0
      store.setState({ openFiles: [file], editorDrafts: { [file.id]: 'typed' } })
      expect(patches).toEqual([])
      flushPureClientDesktopOverlays()
      expect(Object.values(patches[0]?.draftsSet ?? {})).toMatchObject([
        { filePath: file.filePath, dirtyDraftContent: 'typed' }
      ])
      store.setState({ editorDrafts: { [file.id]: 'typed more' } })
      expect(Object.values(patches[1]?.draftsSet ?? {})).toMatchObject([
        { filePath: file.filePath, dirtyDraftContent: 'typed more' }
      ])
    } finally {
      controller.close(false)
      stopOwner()
    }
  })
})

describe('window-wide frozen overlay owner across refused pairing, cold launch, and unload', () => {
  afterEach(() => {
    setPureClientPartitionFrozen(ENV_ID, false)
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('persists edits before/after refused pairing, rolls back unload, handles cold launch/pre-hydration edits, and reconciles unfreeze races', async () => {
    const clearAtOnceMs = Math.ceil(performance.now()) + 20_000
    vi.useFakeTimers()
    const { patches, sessionApi, store, file, tabKey, seed, emit } = setupWindowHost(async () => [
      ENV_ID
    ])
    store.setState(seed('initial'))
    const stopWrites = subscribeWorkspaceSessionHostWrites({
      store,
      api: sessionApi,
      acknowledged: new AcknowledgedWorkspaceSessionEntries()
    })
    const controller = createPureClientFreezeController(ENV_ID, store.getState)
    try {
      await vi.advanceTimersByTimeAsync(clearAtOnceMs)
      controller.settle(true, false)
      patches.length = 0
      store.getState().setEditorDraft(file.id, 'before-refusal')
      controller.close(true)
      controller.unfreeze(false)
      expect(isPureClientPartitionFrozenHost(HOST_ID)).toBe(true)
      store.getState().setEditorDraft(file.id, 'after-refusal')
      await vi.advanceTimersByTimeAsync(600)
      expect(patches.at(-1)?.draftsSet?.[tabKey]?.dirtyDraftContent).toBe('after-refusal')
      expect(patches.at(-1)?.workspacesGone).toBeUndefined()

      store.getState().setEditorDraft(file.id, 'typed-before-quit')
      let failFirst = true
      const staged: unknown[] = []
      const noop = () => {}
      const persist = createShutdownCheckpointPersist({
        shouldCaptureSession: () => true,
        captureTerminalBuffers: noop,
        captureSleepingAgentSessions: noop,
        buildSessionSnapshots: () => [],
        buildUiPatch: () => ({}),
        hasDirtyOpenFiles: () => true,
        isDegradableShutdownInProgress: () => false,
        stageBeforeUnloadSync: (args) => {
          staged.push(args)
          if (failFirst) {
            failFirst = false
            throw new Error('stage refused')
          }
        }
      })
      expect(() => persist.run()).toThrow('stage refused')
      expect(() => persist.run()).not.toThrow()
      const overlay = [
        {
          environmentId: ENV_ID,
          patch: { draftsSet: { [tabKey]: { dirtyDraftContent: 'typed-before-quit' } } }
        }
      ]
      expect(staged).toMatchObject([
        { pureClientOverlays: overlay },
        { pureClientOverlays: overlay }
      ])
      emit(false)
      expect(isPureClientPartitionFrozenHost(HOST_ID)).toBe(false)

      patches.length = 0
      store.setState({ workspaceSessionReady: false, hydrationSucceeded: false })
      await fetchWorkspaceSessionWithRuntimeHostOwners(sessionApi, [])
      expect(isColdStartFrozenPureClientEnv(ENV_ID)).toBe(true)
      store.setState(seed('restored-offline'))
      await vi.advanceTimersByTimeAsync(1_000)
      expect(patches).toEqual([])
      store.getState().setEditorDraft(file.id, 'edited-offline')
      await vi.advanceTimersByTimeAsync(600)
      expect(patches.at(-1)?.draftsSet?.[tabKey]?.dirtyDraftContent).toBe('edited-offline')
      store.getState().clearEditorDraft(file.id)
      store.getState().markFileDirty(file.id, false)
      expect(patches.at(-1)).toMatchObject({ draftsRemove: [tabKey], draftsEnded: [tabKey] })
      expect(patches.at(-1)?.workspacesGone).toBeUndefined()
      emit(false)

      let resolveList!: (envs: string[]) => void
      const race = fetchWorkspaceSessionWithRuntimeHostOwners(
        {
          ...sessionApi,
          listPureClientFrozen: () => new Promise<string[]>((r) => (resolveList = r))
        },
        []
      )
      await Promise.resolve()
      emit(false)
      resolveList([ENV_ID])
      await race
      expect(isPureClientPartitionFrozenHost(HOST_ID)).toBe(false)

      store.setState(store.getInitialState(), true)
      await fetchWorkspaceSessionWithRuntimeHostOwners(sessionApi, [])
      store.setState(seed('A', true, false))
      store.getState().setEditorDraft(file.id, 'B')
      store.setState({ hydrationSucceeded: true })
      await vi.advanceTimersByTimeAsync(600)
      expect(patches.at(-1)?.draftsSet?.[tabKey]?.dirtyDraftContent).toBe('B')
    } finally {
      stopWrites()
    }
  })

  it('retains unacknowledged in-flight edits across overlapping flushes, unload, refused discards, and rollback timer rearm', async () => {
    vi.useFakeTimers()
    const { file, tabKey, seed } = setupWindowHost()
    const base = seed('A')
    const sent: PureClientDesktopOverlayPatch[] = []
    let resolveFirst!: (ok: boolean) => void
    let call = 0
    const overlaySync = createPureClientDesktopOverlaySync(ENV_ID, {
      initialState: base,
      sendPatch: (_e, patch) => {
        sent.push(patch)
        return ++call === 1 ? new Promise<boolean>((r) => (resolveFirst = r)) : call !== 3
      }
    })
    try {
      const stateB = { ...base, editorDrafts: { [file.id]: 'B' } }
      overlaySync.sync(stateB)
      await vi.advanceTimersByTimeAsync(500)
      const [f1, f2] = [overlaySync.flush(stateB), overlaySync.flush(stateB)]
      const taken = overlaySync.takeUnloadPatch(stateB)
      expect(taken?.patch.draftsSet?.[tabKey]?.dirtyDraftContent).toBe('B')
      taken?.rollback()
      resolveFirst(false)
      expect(await Promise.all([f1, f2])).toEqual([false, false])

      expect(await overlaySync.flush(stateB)).toBe(true)
      const clean: AppState = {
        ...base,
        openFiles: [{ ...file, isDirty: false }],
        editorDrafts: {}
      }
      overlaySync.sync(clean)
      expect(await overlaySync.flush(clean)).toBe(false)
      expect(await overlaySync.flush(clean)).toBe(true)
      expect(sent.at(-1)).toMatchObject({ draftsRemove: [tabKey], draftsEnded: [tabKey] })

      const stateD = { ...base, editorDrafts: { [file.id]: 'D' } }
      overlaySync.sync(stateD)
      for (let i = 0; i < 2; i++) {
        const u = overlaySync.takeUnloadPatch(stateD)
        expect(u?.patch.draftsSet?.[tabKey]?.dirtyDraftContent).toBe('D')
        u?.rollback()
      }
      const before = sent.length
      await vi.advanceTimersByTimeAsync(600)
      expect(sent.length).toBeGreaterThan(before)
      expect(sent.at(-1)?.draftsSet?.[tabKey]?.dirtyDraftContent).toBe('D')
    } finally {
      overlaySync.dispose()
    }
  })
})
