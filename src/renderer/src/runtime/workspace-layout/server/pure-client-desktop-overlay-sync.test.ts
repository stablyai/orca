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
import { AcknowledgedWorkspaceSessionEntries } from '@/lib/workspace/persistence/workspace-session-acknowledged-entries'
import { fetchWorkspaceSessionWithRuntimeHostOwners } from '@/lib/workspace/persistence/workspace-session-host-hydration'
import { subscribeWorkspaceSessionHostWrites } from '@/lib/workspace/persistence/workspace-session-host-write-subscriber'
import {
  isColdStartFrozenPureClientEnv,
  isPureClientPartitionFrozenHost,
  setFrameDrawnServerWorkspaces,
  setPureClientPartitionFrozen
} from '../../web-session-tabs-sync/frame-drawn/frame-drawn-server-workspace-set'
import { recoveredDraftPatches } from './pure-client-desktop-overlay-diff'
import { createPureClientDesktopOverlaySync } from './pure-client-desktop-overlay-sync'
import {
  createPureClientFreezeController,
  onOverlayBackendConnection,
  scheduleRecoveringTexts
} from './pure-client-freeze-controller'
import {
  collectPureClientOverlayUnloadPatches,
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
      void overlaySync.flush(changes.at(-1)!)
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
      void overlaySync.flush(end === 'saved' ? clean : { ...clean, openFiles: [] })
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
    void overlaySync.flush(withNote)
    expect(patches[2]?.browserAnnotationsSet).toEqual({
      'remote-page-2': { worktreeId: WORKTREE_ID, annotations: [note] }
    })

    // Reject an annotation removal, then verify the next flush retries it.
    rejectNext = true
    overlaySync.sync(cleanState, true)
    await Promise.resolve()
    void overlaySync.flush(cleanState)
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
    void overlaySync.flush(cleanState)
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
  const filePath = '/srv/ws-1/a.txt'

  function withTypedDraft(state: AppState): AppState {
    return {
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
  }

  afterEach(() => {
    setPureClientPartitionFrozen(ENV_ID, false)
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
    let state = { ...makeBaseState(), workspaceSessionReady: true, hydrationSucceeded: true }
    let notify: (s: AppState) => void = () => {}
    const stopOwner = installFrozenPureClientOverlayOwner({
      getState: () => state,
      subscribe: (fn) => ((notify = fn), () => {})
    })
    const controller = createPureClientFreezeController(ENV_ID, () => state)
    controller.settle(true, false)
    patches.length = 0
    state = withTypedDraft(state)
    notify(state)
    expect(patches).toEqual([])
    void flushPureClientDesktopOverlays()
    expect(Object.values(patches[0]?.draftsSet ?? {})).toMatchObject([
      { filePath, dirtyDraftContent: 'typed' }
    ])
    // The server may take a moment to move the tab: typing until then goes along too.
    state = { ...state, editorDrafts: { [filePath]: 'typed more' } }
    notify(state)
    expect(Object.values(patches[1]?.draftsSet ?? {})).toMatchObject([
      { filePath, dirtyDraftContent: 'typed more' }
    ])
    controller.close(false)
    stopOwner()
  })

  it('sends the latest text before a returning frame can take its tab, even with the server offline', async () => {
    let state = makeBaseState()
    const getState = () => state
    const patches: PureClientDesktopOverlayPatch[] = []
    let fail = false
    vi.stubGlobal('window', {
      api: {
        ssh: { onBackendConnectionChanged: () => {} },
        session: {
          savePureClientDesktopOverlay: async (_: string, patch: PureClientDesktopOverlayPatch) => {
            patches.push(patch)
            if (fail) {
              throw new Error('write failed')
            }
          }
        }
      }
    })
    const original = createPureClientFreezeController(ENV_ID, getState)
    original.settle(true, false)
    onOverlayBackendConnection(false, getState)
    original.close(true)
    patches.length = 0
    state = withTypedDraft(state)
    expect(await flushPureClientDesktopOverlays()).toBe(false)
    expect(patches).toEqual([])
    fail = true
    onOverlayBackendConnection(true, getState)
    const saves = [flushPureClientDesktopOverlays(), flushPureClientDesktopOverlays()]
    expect(patches).toEqual([
      {
        draftsSet: {
          [pureClientDraftTabKey(WORKTREE_ID, filePath)]: expect.objectContaining({
            dirtyDraftContent: 'typed',
            startedHere: true
          })
        }
      }
    ])
    expect(await Promise.all(saves)).toEqual([false, false])
    fail = false
    vi.useFakeTimers()
    try {
      state = { ...state, editorDrafts: { [filePath]: 'while the server is offline' } }
      scheduleRecoveringTexts()
      await vi.runOnlyPendingTimersAsync()
      expect(Object.values(patches.at(-1)?.draftsSet ?? {})).toMatchObject([
        { dirtyDraftContent: 'while the server is offline', startedHere: true }
      ])
      const count = patches.length
      state = { ...state, editorDrafts: { ...state.editorDrafts, local: 'unrelated edit' } }
      scheduleRecoveringTexts()
      await vi.runOnlyPendingTimersAsync()
      expect(await flushPureClientDesktopOverlays()).toBe(true)
      expect(patches).toHaveLength(count)
    } finally {
      vi.useRealTimers()
    }
    state = { ...state, editorDrafts: { [filePath]: 'typed more' } }
    const retry = flushPureClientDesktopOverlays()
    state = { ...state, editorDrafts: { [filePath]: 'latest' } }
    const next = createPureClientFreezeController(ENV_ID, getState)
    expect(await Promise.all([retry, flushPureClientDesktopOverlays()])).toEqual([true, true])
    expect(Object.values(patches.at(-1)?.draftsSet ?? {})).toMatchObject([
      { dirtyDraftContent: 'latest' }
    ])
    state = makeBaseState()
    next.settle(true, false)
    next.close(true)
  })

  it('reports a failed save to both callers waiting for the same text', async () => {
    const sync = createPureClientDesktopOverlaySync(ENV_ID, {
      sendPatch: () => Promise.reject(new Error('disk full'))
    })
    const state = withTypedDraft(makeBaseState())
    expect(await Promise.all([sync.flush(state), sync.flush(state)])).toEqual([false, false])
    sync.dispose()
  })
})

function setupWindowHost(listPureClientFrozen?: () => Promise<string[]>) {
  const patches: PureClientDesktopOverlayPatch[] = []
  const listeners = new Set<(e: { environmentId: string; frozen: boolean }) => void>()
  const noop = () => {}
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
  const win = { api: { session: sessionApi }, addEventListener: noop, removeEventListener: noop }
  vi.stubGlobal('window', win)
  const [store, fp] = [createTestStore(), '/srv/ws-1/a.txt']
  const base = makeBaseState()
  const file = {
    id: fp,
    filePath: fp,
    relativePath: 'a.txt',
    worktreeId: WORKTREE_ID,
    language: 'plaintext',
    mode: 'edit' as const,
    isDirty: true,
    runtimeEnvironmentId: ENV_ID
  }
  const tabKey = pureClientDraftTabKey(WORKTREE_ID, fp)
  const g = { id: 'g-1', worktreeId: WORKTREE_ID, activeTabId: fp, tabOrder: [fp] }
  const seed = (draft: string, ready = true, hydrated = true) => ({
    ...base,
    workspaceSessionReady: ready,
    hydrationSucceeded: hydrated,
    groupsByWorktree: { [WORKTREE_ID]: [g] },
    openFiles: [file],
    editorDrafts: { [fp]: draft }
  })
  const emit = (frozen: boolean) => listeners.forEach((fn) => fn({ environmentId: ENV_ID, frozen }))
  return { patches, sessionApi, store, file, tabKey, seed, emit }
}

describe('window-wide frozen overlay owner across refused pairing, cold launch, and unload', () => {
  const OTHER_ENV = 'env-other-cold'
  afterEach(() => {
    setPureClientPartitionFrozen(ENV_ID, false)
    setPureClientPartitionFrozen(OTHER_ENV, false)
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('persists edits across refusal, unload rollback, cold launch, pre-hydration edits/discards, remount, and unfreeze races', async () => {
    const clearAtOnceMs = Math.ceil(performance.now()) + 20_000
    vi.useFakeTimers()
    let frozenList = [ENV_ID]
    const host = setupWindowHost(async () => frozenList)
    const { patches, sessionApi, store, file, tabKey, seed, emit } = host
    const edit = (d: string) => store.getState().setEditorDraft(file.id, d)
    const lastDraft = () => patches.at(-1)?.draftsSet?.[tabKey]?.dirtyDraftContent
    const coldReset = async () => {
      patches.length = 0
      store.setState(store.getInitialState(), true)
      await fetchWorkspaceSessionWithRuntimeHostOwners(sessionApi, [])
    }
    store.setState(seed('initial'))
    const acknowledged = new AcknowledgedWorkspaceSessionEntries()
    const stopWrites = subscribeWorkspaceSessionHostWrites({ store, api: sessionApi, acknowledged })
    const controller = createPureClientFreezeController(ENV_ID, store.getState)
    let stopOwner: (() => void) | null = null
    try {
      await vi.advanceTimersByTimeAsync(clearAtOnceMs)
      controller.settle(true, false)
      patches.length = 0
      edit('before-refusal')
      controller.close(true)
      controller.unfreeze(false)
      expect(isPureClientPartitionFrozenHost(HOST_ID)).toBe(true)
      edit('after-refusal')
      await vi.advanceTimersByTimeAsync(600)
      expect([lastDraft(), patches.at(-1)?.workspacesGone]).toEqual(['after-refusal', undefined])

      edit('typed-before-quit')
      const u1 = collectPureClientOverlayUnloadPatches()
      u1.rollback()
      const u2 = collectPureClientOverlayUnloadPatches()
      const d = { draftsSet: { [tabKey]: { dirtyDraftContent: 'typed-before-quit' } } }
      const o = [{ environmentId: ENV_ID, patch: d }]
      expect([u1.entries, u2.entries]).toMatchObject([o, o])
      emit(false)
      expect(isPureClientPartitionFrozenHost(HOST_ID)).toBe(false)

      await coldReset()
      expect(isColdStartFrozenPureClientEnv(ENV_ID)).toBe(true)
      store.setState(seed('restored-offline'))
      await vi.advanceTimersByTimeAsync(1_000)
      expect(patches).toEqual([])
      edit('edited-offline')
      await vi.advanceTimersByTimeAsync(600)
      expect(lastDraft()).toBe('edited-offline')
      store.getState().clearEditorDraft(file.id)
      store.getState().markFileDirty(file.id, false)
      const ended = { draftsRemove: [tabKey], draftsEnded: [tabKey] }
      expect(patches.at(-1)).toMatchObject(ended)
      expect(patches.at(-1)?.workspacesGone).toBeUndefined()
      emit(false)

      let resolveList!: (envs: string[]) => void
      const list = () => new Promise<string[]>((r) => (resolveList = r))
      const race = fetchWorkspaceSessionWithRuntimeHostOwners(
        { ...sessionApi, listPureClientFrozen: list },
        []
      )
      await Promise.resolve()
      emit(false)
      resolveList([ENV_ID])
      await race
      expect(isPureClientPartitionFrozenHost(HOST_ID)).toBe(false)

      await coldReset()
      store.setState(seed('A', true, false))
      edit('B')
      store.setState({ hydrationSucceeded: true })
      await vi.advanceTimersByTimeAsync(600)
      expect(lastDraft()).toBe('B')
      stopWrites()
      setPureClientPartitionFrozen(ENV_ID, false)

      // Pre-hydration local edits schedule 0 frozen timers; dirty remount keeps B; untouched OTHER_ENV sends 0.
      frozenList = [ENV_ID, OTHER_ENV]
      const mk = (id: string, env?: string) => ({
        ...file,
        id,
        filePath: id,
        runtimeEnvironmentId: env
      })
      const [otherFile, localFile] = [mk('/srv/b.txt', OTHER_ENV), mk('/l.txt')]
      stopOwner = installFrozenPureClientOverlayOwner(store)
      await coldReset()
      const drafts = { [file.id]: 'A', [otherFile.id]: 'X', [localFile.id]: 'L0' }
      store.setState({
        ...seed('A', true, false),
        openFiles: [file, otherFile, localFile],
        editorDrafts: drafts
      })
      for (let i = 1; i <= 5; i++) {
        store.getState().setEditorDraft(localFile.id, `L${i}`)
      }
      store.setState({ hydrationSucceeded: true })
      expect(vi.getTimerCount()).toBe(0)
      edit('B')
      expect(patches).toEqual([])
      stopOwner()
      stopOwner = installFrozenPureClientOverlayOwner(store)
      await vi.advanceTimersByTimeAsync(600)
      expect([patches.length, lastDraft()]).toEqual([1, 'B'])
      setPureClientPartitionFrozen(ENV_ID, false)
      setPureClientPartitionFrozen(OTHER_ENV, false)

      // Pre-hydration discard + close emits draftsRemove and draftsEnded on admission.
      await coldReset()
      store.setState(seed('A', true, false))
      store.getState().clearEditorDraft(file.id)
      store.getState().markFileDirty(file.id, false)
      store.setState({ openFiles: [], hydrationSucceeded: true })
      expect(patches.at(-1)).toMatchObject(ended)
    } finally {
      stopOwner?.()
      stopWrites()
    }
  })

  it('retains unacknowledged edits, discards, rollback rearms, and refused/throwing tab selections', async () => {
    vi.useFakeTimers()
    const { file, tabKey, seed } = setupWindowHost()
    const base = seed('A')
    const draftOf = (p?: PureClientDesktopOverlayPatch) => p?.draftsSet?.[tabKey]?.dirtyDraftContent
    const withDraft = (d: string) => ({ ...base, editorDrafts: { [file.id]: d } })
    const sent: PureClientDesktopOverlayPatch[] = []
    let resolveFirst!: (ok: boolean) => void
    let call = 0
    const overlaySync = createPureClientDesktopOverlaySync(ENV_ID, {
      initialState: base,
      sendPatch: (_e, p) => (
        sent.push(p),
        ++call === 1 ? new Promise<boolean>((r) => (resolveFirst = r)) : call !== 3
      )
    })
    try {
      const stateB = withDraft('B')
      overlaySync.sync(stateB)
      await vi.advanceTimersByTimeAsync(500)
      const [f1, f2] = [overlaySync.flush(stateB), overlaySync.flush(stateB)]
      const taken = overlaySync.takeUnloadPatch(stateB)
      expect(draftOf(taken?.patch)).toBe('B')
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
      const discardRes = [await overlaySync.flush(clean), await overlaySync.flush(clean)]
      expect(discardRes).toEqual([false, true])
      expect(sent.at(-1)).toMatchObject({ draftsRemove: [tabKey], draftsEnded: [tabKey] })

      const stateD = withDraft('D')
      overlaySync.sync(stateD)
      for (let i = 0; i < 2; i++) {
        const u = overlaySync.takeUnloadPatch(stateD)
        expect(draftOf(u?.patch)).toBe('D')
        u?.rollback()
      }
      const before = sent.length
      await vi.advanceTimersByTimeAsync(600)
      expect([sent.length > before, draftOf(sent.at(-1))]).toEqual([true, 'D'])

      setFrameDrawnServerWorkspaces(ENV_ID, new Set([WORKTREE_ID]))
      const selSent: PureClientDesktopOverlayPatch[] = []
      const g1 = { id: 'g-1', worktreeId: WORKTREE_ID }
      let mode: 'false' | 'throw' | 'ok' = 'false'
      const selSync = createPureClientDesktopOverlaySync(ENV_ID, {
        initialState: base,
        sendPatch: (_e, p) => {
          selSent.push(p)
          if (mode === 'throw') {
            mode = 'ok'
            throw new Error('sync boom')
          }
          return mode === 'false' ? ((mode = 'ok'), false) : true
        }
      })
      const withTab = (t: string): AppState => ({
        ...base,
        groupsByWorktree: { [WORKTREE_ID]: [{ ...g1, activeTabId: t, tabOrder: [t] }] }
      })
      const tabOf = (p?: PureClientDesktopOverlayPatch) =>
        p?.tabSelectionSet?.[WORKTREE_ID]?.groups['g-1']?.activeTabId
      try {
        const r = [await selSync.flush(withTab('tab-2')), await selSync.flush(withTab('tab-2'))]
        expect([r, selSent.length, tabOf(selSent.at(-1))]).toEqual([[false, true], 2, 'tab-2'])
        mode = 'throw'
        expect(await selSync.flush(withTab('tab-3'))).toBe(false)
        expect(tabOf(selSync.takeUnloadPatch(withTab('tab-3'))?.patch)).toBe('tab-3')
      } finally {
        selSync.dispose()
        setFrameDrawnServerWorkspaces(ENV_ID, new Set())
      }
    } finally {
      overlaySync.dispose()
    }
  })
})
