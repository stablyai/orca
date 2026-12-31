import { afterEach, describe, expect, it, vi } from 'vitest'
import { toRuntimeExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { browserPageNote } from '@/store/workspace-layout/frames/testing/browser-page-note.test-fixture'
import type { BrowserPage } from '../../../../../shared/browser/workspaces/browser-workspace-types'
import type { PureClientDesktopOverlayPatch } from '../../../../../shared/workspace-session/pure-client-desktop-overlay'
import type { AppState } from '@/store/types'
import { pureClientDraftTabKey } from '../../../../../shared/workspace-session/pure-client-desktop-overlay'
import type { PersistedOpenFile } from '../../../../../shared/workspace-session/workspace-session-state-types'
import {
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
import { createServerStreamReconciler } from './server-layout-stream-policy'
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
    const sub = (f: (s: AppState) => void) => ((notify = f), () => {})
    const stopOwner = installFrozenPureClientOverlayOwner({ getState: () => state, subscribe: sub })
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

  it('retains unacknowledged edits, discards, selections, browser updates, and cold-before-stream left drafts', async () => {
    vi.useFakeTimers()
    type P = PureClientDesktopOverlayPatch
    const [W, B, base] = [WORKTREE_ID, BROWSER_TAB_ID, withTypedDraft(makeBaseState())]
    const [key, bp] = [pureClientDraftTabKey(W, filePath), base.browserPagesByWorkspace[B]![0]!]
    const sent: P[] = []
    const tick = (n: number) => vi.advanceTimersByTimeAsync(n)
    const g1 = (t: string) => [{ id: 'g-1', worktreeId: W, activeTabId: t, tabOrder: [t] }]
    const pageOf = (url: string, sessionProfileId: string): AppState => ({
      ...base,
      groupsByWorktree: { [W]: g1(filePath) },
      browserPagesByWorkspace: { [B]: [{ ...bp, url }] },
      browserTabsByWorktree: { [W]: [{ ...bp, id: B, sessionProfileId }] }
    })
    const init = pageOf('https://a.example', 'p-a')
    const dOf = (x?: P) => x?.draftsSet?.[key]?.dirtyDraftContent
    const tOf = (x?: P) => x?.tabSelectionSet?.[W]?.groups['g-1']?.activeTabId
    let [resolveP, rejP]: [(ok: boolean) => void, (e: Error) => void] = [() => {}, () => {}]
    let mode: 'p' | 'f' | 't' | 'ok' = 'p'
    const sendPatch = (_e: string, p: P) => {
      const m = (sent.push(p), mode)
      mode = 'ok'
      if (m === 't') {
        throw new Error('boom')
      }
      return m === 'p'
        ? new Promise<boolean>((r, j) => void ((resolveP = r), (rejP = j)))
        : m !== 'f'
    }
    setFrameDrawnServerWorkspaces(ENV_ID, new Set([W]))
    const s = createPureClientDesktopOverlaySync(ENV_ID, { initialState: init, sendPatch })
    const [fl, f0] = [(x: AppState) => s.flush(x), init.openFiles[0]!]
    let stop: (() => void) | undefined
    try {
      const [stB, stD] = ['B', 'D'].map((v) => ({ ...init, editorDrafts: { [filePath]: v } }))
      s.sync(stB!)
      await tick(500)
      const [f1, f2, taken] = [fl(stB!), fl(stB!), s.takeUnloadPatch(stB!)]
      void (taken?.rollback(), resolveP(false))
      const r1 = [dOf(taken?.patch), await Promise.all([f1, f2]), await fl(stB!)]
      expect(r1).toEqual(['B', [false, false], true])
      const clean = { ...init, openFiles: [{ ...f0, isDirty: false }], editorDrafts: {} }
      void ((mode = 'f'), s.sync(clean))
      const ended = { draftsRemove: [key], draftsEnded: [key] }
      expect([await fl(clean), await fl(clean), sent.at(-1)]).toMatchObject([false, true, ended])
      void (s.sync(stD!), [1, 2].forEach(() => s.takeUnloadPatch(stD!)?.rollback()))
      await tick(600)
      expect(dOf(sent.at(-1))).toBe('D')
      const gw = (t: string) => ({ ...stD!, groupsByWorktree: { [W]: g1(t) } })
      const [t2, t3] = [gw('tab-2'), gw('tab-3')]
      mode = 'f'
      expect([await fl(t2), await fl(t2), tOf(sent.at(-1))]).toEqual([false, true, 'tab-2'])
      mode = 't'
      expect([await fl(t3), tOf(s.takeUnloadPatch(t3)?.patch)]).toEqual([false, 'tab-3'])
      mode = 'f'
      const pb = { ...t3, ...pageOf('https://b.example', 'p-b'), editorDrafts: stD!.editorDrafts }
      const closed = { ...t3, browserPagesByWorkspace: {}, browserTabsByWorktree: {} }
      const rm = { browserPagesRemove: [B], browserTabMetaRemove: [B] }
      expect([await fl(pb), await fl(closed), sent.at(-1)]).toMatchObject([false, true, rm])
      await tick(Math.ceil(performance.now()) + 20_000)
      const session = { setPureClientFrozen: () => true, savePureClientDesktopOverlay: sendPatch }
      vi.stubGlobal('window', { api: { ssh: { onBackendConnectionChanged: () => {} }, session } })
      let cur: AppState = { ...base, workspaceSessionReady: true, hydrationSucceeded: true }
      let notify: (x: AppState) => void = () => {}
      const set = (p: Partial<AppState>) => notify((cur = { ...cur, ...p }))
      setPureClientPartitionFrozen(ENV_ID, true, { coldStart: true })
      const sub = (f: (x: AppState) => void) => ((notify = f), () => {})
      stop = installFrozenPureClientOverlayOwner({ getState: () => cur, subscribe: sub })
      const ctrl = createPureClientFreezeController(ENV_ID, () => cur)
      ctrl.settle(true, false)
      await Promise.resolve()
      void ((mode = 'p'), set({ editorDrafts: { [filePath]: 'newest' } }))
      await tick(500)
      void (set({ openFiles: [], editorDrafts: {} }), rejP(new Error('lost')))
      await tick(0)
      void (onOverlayBackendConnection(false, () => cur), ctrl.close(true))
      const blk = { snapshot: { verification: 'blocked' as const, retired: false } }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal reconciler fixture
      const [st, envs] = [new Map([[ENV_ID, blk]]) as never, [{ id: ENV_ID }] as never]
      const noop = () => ({ close: () => {}, gated: () => new Set<string>() })
      createServerStreamReconciler(() => st, noop).reconcile(envs, st)
      void ((sent.length = 0), onOverlayBackendConnection(true, () => cur))
      await Promise.resolve()
      const got = sent[0]?.draftsSet?.[key]
      expect(got).toMatchObject({ dirtyDraftContent: 'newest', startedHere: true })
    } finally {
      void (stop?.(), s.dispose(), setFrameDrawnServerWorkspaces(ENV_ID, new Set()))
      vi.useRealTimers()
    }
  })
})
