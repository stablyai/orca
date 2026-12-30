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
  isPureClientPartitionFrozenHost,
  setPureClientPartitionFrozen
} from '../../web-session-tabs-sync/frame-drawn/frame-drawn-server-workspace-set'
import { recoveredDraftPatches } from './pure-client-desktop-overlay-diff'
import { createPureClientDesktopOverlaySync } from './pure-client-desktop-overlay-sync'
import { createPureClientFreezeController } from './pure-client-freeze-controller'
import { flushPureClientDesktopOverlays } from './pure-client-overlay-flush'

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

describe('flushPureClientDesktopOverlays', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('sends a just typed text at once, before its tab leaves the window', () => {
    const patches: PureClientDesktopOverlayPatch[] = []
    vi.stubGlobal('window', {
      api: {
        session: {
          savePureClientDesktopOverlay: async (
            _envId: string,
            patch: PureClientDesktopOverlayPatch
          ) => void patches.push(patch)
        }
      }
    })
    let state = makeBaseState()
    const controller = createPureClientFreezeController(ENV_ID, () => state)
    controller.settle(true, false)
    patches.length = 0
    const filePath = '/srv/ws-1/a.txt'
    state = {
      ...state,
      openFiles: [
        {
          id: filePath,
          filePath,
          relativePath: 'a.txt',
          worktreeId: WORKTREE_ID,
          language: 'plaintext',
          mode: 'edit',
          isDirty: true,
          runtimeEnvironmentId: ENV_ID
        }
      ],
      editorDrafts: { [filePath]: 'typed' }
    }
    controller.onStoreChange(state, true)
    expect(patches).toEqual([])
    flushPureClientDesktopOverlays()
    expect(Object.values(patches[0]?.draftsSet ?? {})).toMatchObject([
      { filePath, dirtyDraftContent: 'typed' }
    ])
    // The server may take a moment to move the tab: typing until then goes along too.
    state = { ...state, editorDrafts: { [filePath]: 'typed more' } }
    controller.onStoreChange(state, true)
    expect(Object.values(patches[1]?.draftsSet ?? {})).toMatchObject([
      { filePath, dirtyDraftContent: 'typed more' }
    ])
    controller.close(false)
  })
})

describe('window-wide frozen overlay owner across refused pairing, cold launch, and unload', () => {
  afterEach(() => {
    setPureClientPartitionFrozen(ENV_ID, false)
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('keeps persisting edits before and after refused pairing and rolls back failed unload staging', async () => {
    // Capture real uptime before fake timers so advancing always clears any prior TAB_MOVE_WINDOW_MS.
    const clearAtOnceMs = Math.ceil(performance.now()) + 20_000
    vi.useFakeTimers()
    const patches: PureClientDesktopOverlayPatch[] = []
    const frozenListeners = new Set<(event: { environmentId: string; frozen: boolean }) => void>()
    const sessionApi = {
      get: async () => getDefaultWorkspaceSession(),
      patch: async () => {},
      patchEntries: async () => ({ status: 'applied' as const }),
      savePureClientDesktopOverlay: async (
        _envId: string,
        patch: PureClientDesktopOverlayPatch
      ) => {
        patches.push(patch)
        return true
      },
      onPureClientFrozenChanged: (
        cb: (event: { environmentId: string; frozen: boolean }) => void
      ) => {
        frozenListeners.add(cb)
        return () => {
          frozenListeners.delete(cb)
        }
      }
    }
    vi.stubGlobal('window', {
      api: { session: sessionApi },
      addEventListener() {},
      removeEventListener() {}
    })
    const store = createTestStore()
    const filePath = '/srv/ws-1/a.txt'
    const tabKey = pureClientDraftTabKey(WORKTREE_ID, filePath)
    const base = makeBaseState()
    const openFile = {
      id: filePath,
      filePath,
      relativePath: 'a.txt',
      worktreeId: WORKTREE_ID,
      language: 'plaintext',
      mode: 'edit' as const,
      isDirty: true,
      runtimeEnvironmentId: ENV_ID
    }
    store.setState({
      ...base,
      workspaceSessionReady: true,
      hydrationSucceeded: true,
      groupsByWorktree: {
        [WORKTREE_ID]: [
          { id: 'g-1', worktreeId: WORKTREE_ID, activeTabId: filePath, tabOrder: [filePath] }
        ]
      },
      openFiles: [openFile],
      editorDrafts: { [filePath]: 'initial' }
    })

    const stopWrites = subscribeWorkspaceSessionHostWrites({
      store,
      api: sessionApi,
      acknowledged: new AcknowledgedWorkspaceSessionEntries()
    })
    const controller = createPureClientFreezeController(ENV_ID, store.getState)
    try {
      // Advance past TAB_MOVE_WINDOW_MS from any prior flushPureClientDesktopOverlays test so debounce applies.
      await vi.advanceTimersByTimeAsync(clearAtOnceMs)
      controller.settle(true, false)
      expect(isPureClientPartitionFrozenHost(HOST_ID)).toBe(true)
      patches.length = 0

      // Edit within <500ms before pairing refusal closes the live stream (notifyMain = false).
      store.getState().setEditorDraft(filePath, 'before-refusal')
      controller.close(true)
      controller.unfreeze(false)
      expect(isPureClientPartitionFrozenHost(HOST_ID)).toBe(true)

      // Post-refusal edit while stream is closed must still debounce and flush into overlay.
      store.getState().setEditorDraft(filePath, 'after-refusal')
      await vi.advanceTimersByTimeAsync(600)
      expect(patches.at(-1)?.draftsSet?.[tabKey]?.dirtyDraftContent).toBe('after-refusal')
      expect(patches.at(-1)?.workspacesGone).toBeUndefined()

      // Unsent edit staged synchronously on beforeunload; if staging throws, retry still sends it.
      store.getState().setEditorDraft(filePath, 'typed-before-quit')
      let failFirst = true
      const stagedPayloads: unknown[] = []
      const persist = createShutdownCheckpointPersist({
        shouldCaptureSession: () => true,
        captureTerminalBuffers: () => {},
        captureSleepingAgentSessions: () => {},
        buildSessionSnapshots: () => [],
        buildUiPatch: () => ({}),
        hasDirtyOpenFiles: () => true,
        isDegradableShutdownInProgress: () => false,
        stageBeforeUnloadSync: (args) => {
          stagedPayloads.push(args)
          if (failFirst) {
            failFirst = false
            throw new Error('stage refused')
          }
        }
      })
      expect(() => persist.run()).toThrow('stage refused')
      expect(() => persist.run()).not.toThrow()
      expect(stagedPayloads).toHaveLength(2)
      expect(stagedPayloads[0]).toMatchObject({
        pureClientOverlays: [
          {
            environmentId: ENV_ID,
            patch: { draftsSet: { [tabKey]: { dirtyDraftContent: 'typed-before-quit' } } }
          }
        ]
      })
      expect(stagedPayloads[1]).toMatchObject({
        pureClientOverlays: [
          {
            environmentId: ENV_ID,
            patch: { draftsSet: { [tabKey]: { dirtyDraftContent: 'typed-before-quit' } } }
          }
        ]
      })

      // Main broadcasting unfreeze (Disconnect / Re-pair / Remove) unfreezes cleanly.
      for (const listener of frozenListeners) {
        listener({ environmentId: ENV_ID, frozen: false })
      }
      expect(isPureClientPartitionFrozenHost(HOST_ID)).toBe(false)
    } finally {
      stopWrites()
    }
  })

  it('incurs zero startup IPC on untouched cold-launch frozen hosts, persists later edits/discards without workspacesGone, and reconciles startup unfreeze races', async () => {
    vi.useFakeTimers()
    const patches: PureClientDesktopOverlayPatch[] = []
    const frozenListeners = new Set<(event: { environmentId: string; frozen: boolean }) => void>()
    const emitFrozenChanged = (event: { environmentId: string; frozen: boolean }): void => {
      for (const listener of frozenListeners) {
        listener(event)
      }
    }
    const sessionApi = {
      get: async () => getDefaultWorkspaceSession(),
      patch: async () => {},
      patchEntries: async () => ({ status: 'applied' as const }),
      listPureClientFrozen: async () => [ENV_ID],
      savePureClientDesktopOverlay: async (
        _envId: string,
        patch: PureClientDesktopOverlayPatch
      ) => {
        patches.push(patch)
        return true
      },
      onPureClientFrozenChanged: (
        cb: (event: { environmentId: string; frozen: boolean }) => void
      ) => {
        frozenListeners.add(cb)
        return () => {
          frozenListeners.delete(cb)
        }
      }
    }
    vi.stubGlobal('window', {
      api: { session: sessionApi },
      addEventListener() {},
      removeEventListener() {}
    })
    const store = createTestStore()
    const filePath = '/srv/ws-1/cold.txt'
    const tabKey = pureClientDraftTabKey(WORKTREE_ID, filePath)
    const openFile = {
      id: filePath,
      filePath,
      relativePath: 'cold.txt',
      worktreeId: WORKTREE_ID,
      language: 'plaintext',
      mode: 'edit' as const,
      isDirty: true,
      runtimeEnvironmentId: ENV_ID
    }
    const stopWrites = subscribeWorkspaceSessionHostWrites({
      store,
      api: sessionApi,
      acknowledged: new AcknowledgedWorkspaceSessionEntries()
    })
    try {
      await fetchWorkspaceSessionWithRuntimeHostOwners(sessionApi, [])
      expect(isPureClientPartitionFrozenHost(HOST_ID)).toBe(true)

      // Hydrate restored session and open persistence gate: untouched host must emit 0 startup IPC.
      store.setState({
        ...makeBaseState(),
        workspaceSessionReady: true,
        hydrationSucceeded: true,
        groupsByWorktree: {
          [WORKTREE_ID]: [
            { id: 'g-1', worktreeId: WORKTREE_ID, activeTabId: filePath, tabOrder: [filePath] }
          ]
        },
        openFiles: [openFile],
        editorDrafts: { [filePath]: 'restored-offline' }
      })
      await vi.advanceTimersByTimeAsync(1_000)
      expect(patches).toEqual([])

      // Subsequent edit persists via overlay without false workspacesGone.
      store.getState().setEditorDraft(filePath, 'edited-offline')
      await vi.advanceTimersByTimeAsync(600)
      expect(patches.at(-1)?.draftsSet?.[tabKey]?.dirtyDraftContent).toBe('edited-offline')
      expect(patches.at(-1)?.workspacesGone).toBeUndefined()

      // Subsequent discard clears overlay draft without false workspacesGone.
      store.getState().clearEditorDraft(filePath)
      store.getState().markFileDirty(filePath, false)
      expect(patches.at(-1)?.draftsRemove).toEqual([tabKey])
      expect(patches.at(-1)?.draftsEnded).toEqual([tabKey])
      expect(patches.at(-1)?.workspacesGone).toBeUndefined()

      // Window-wide listener unfreezes when main broadcasts Disconnect / Remove / Downgrade.
      emitFrozenChanged({ environmentId: ENV_ID, frozen: false })
      expect(isPureClientPartitionFrozenHost(HOST_ID)).toBe(false)

      // Startup race: unfreeze broadcast arriving during in-flight listPureClientFrozen wins over stale list.
      let resolveList!: (envs: string[]) => void
      const listPromise = new Promise<string[]>((resolve) => {
        resolveList = resolve
      })
      const hydrationPromise = fetchWorkspaceSessionWithRuntimeHostOwners(
        { ...sessionApi, listPureClientFrozen: () => listPromise },
        []
      )
      await Promise.resolve()
      emitFrozenChanged({ environmentId: ENV_ID, frozen: false })
      resolveList([ENV_ID])
      await hydrationPromise
      expect(isPureClientPartitionFrozenHost(HOST_ID)).toBe(false)
    } finally {
      stopWrites()
    }
  })
})
