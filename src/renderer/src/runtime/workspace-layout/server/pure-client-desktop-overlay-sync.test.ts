import { pendingHandovers, forgetTextsHadOf } from './stored-texts-known-here'
import { newOverlayEntry } from '../../../../../main/runtime/workspace-layout/remote-server-desktop-overlay-parse'
import { applyOverlayPatchToEntry } from '../../../../../main/runtime/workspace-layout/remote-server-desktop-overlay-mutate'
import { createStore } from 'zustand/vanilla'
import {
  setPureClientPartitionFrozen,
  listFrozenPureClientEnvironments
} from '../../web-session-tabs-sync/frame-drawn/frame-drawn-server-workspace-set'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { toRuntimeExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { browserPageNote } from '@/store/workspace-layout/frames/testing/browser-page-note.test-fixture'
import type { BrowserPage } from '../../../../../shared/browser/workspaces/browser-workspace-types'
import type { PureClientDesktopOverlayPatch } from '../../../../../shared/workspace-session/pure-client-desktop-overlay'
import type { AppState } from '@/store/types'
import { pureClientDraftTabKey } from '../../../../../shared/workspace-session/pure-client-desktop-overlay'
import type { PersistedOpenFile } from '../../../../../shared/workspace-session/workspace-session-state-types'
import { recoveredDraftPatches } from './pure-client-desktop-overlay-diff'
import { createPureClientDesktopOverlaySync } from './pure-client-desktop-overlay-sync'
import {
  createPureClientFreezeController,
  installPureClientOverlaySavers
} from './pure-client-freeze-controller'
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
      sendPatch: (_envId, patch) => (patches.push(patch), true)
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
        sendPatch: (_envId, patch) => (patches.push(patch), true)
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
        sendPatch: (_envId, patch) => (patches.push(patch), true)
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
      sendPatch: (_envId, patch) => (patches.push(patch), true)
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
        sendPatch: (_envId, patch) => (patches.push(patch), true)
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
      sendPatch: (_envId, patch) => (patches.push(patch), true)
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
      sendPatch: (_envId, patch) => (patches.push(patch), true)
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
        return Promise.resolve(true)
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
    vi.unstubAllGlobals()
  })

  function setup(initial: AppState, session = {}) {
    const store = createStore<AppState>(() => initial)
    let backend!: (connected: boolean) => void
    const patches: PureClientDesktopOverlayPatch[] = []
    vi.stubGlobal('window', {
      api: {
        ssh: {
          onBackendConnectionChanged: (cb: typeof backend) => {
            backend = cb
          }
        },
        session: {
          savePureClientDesktopOverlay: async (_: string, p: PureClientDesktopOverlayPatch) => (
            patches.push(p),
            true
          ),
          ...session
        }
      }
    })
    const stop = installPureClientOverlaySavers(store)
    return { store, patches, stop, backend }
  }

  it.each([0, 501])(
    'preserves detached edits and missing tabs on reconnect after %i ms',
    async (delay) => {
      vi.useFakeTimers()
      const { store, patches, stop } = setup(withTypedDraft(makeBaseState()))
      const controller = createPureClientFreezeController(ENV_ID, store.getState)
      try {
        controller.settle(true, false)
        setPureClientPartitionFrozen(ENV_ID, true)
        expect(patches[0]?.browserPagesSet).toHaveProperty(BROWSER_TAB_ID)
        controller.setLive(false)
        patches.length = 0
        store.setState({ editorDrafts: { [filePath]: 'new text' }, browserPagesByWorkspace: {} })
        store.setState({ openFiles: [], editorDrafts: {} })
        await vi.advanceTimersByTimeAsync(delay)
        controller.setLive(true)
        expect(
          patches.flatMap((p) => Object.values(p.draftsSet ?? {}).map((d) => d.dirtyDraftContent))
        ).toContain('new text')
        expect(
          patches.flatMap((p) => [...(p.draftsRemove ?? []), ...(p.browserPagesRemove ?? [])])
        ).toEqual([])
        controller.setLive(false)
        const page = makeBaseState().browserPagesByWorkspace[BROWSER_TAB_ID]![0]!
        store.setState({
          ...withTypedDraft(makeBaseState()),
          browserPagesByWorkspace: { [BROWSER_TAB_ID]: [{ ...page, title: 'updated' }] }
        })
        await vi.advanceTimersByTimeAsync(delay)
        controller.setLive(true)
        expect(
          patches.flatMap((p) => p.browserPagesSet?.[BROWSER_TAB_ID] ?? []).at(-1)?.title
        ).toBe('updated')
      } finally {
        controller.close()
        stop()
        vi.useRealTimers()
      }
    }
  )

  it('sends a just typed text at once, before its tab leaves the window', () => {
    const { store, patches, stop } = setup(makeBaseState())
    setPureClientPartitionFrozen(ENV_ID, true)
    try {
      store.setState(withTypedDraft(store.getState()))
      expect(patches).toEqual([])
      void flushPureClientDesktopOverlays()
      expect(Object.values(patches[0]?.draftsSet ?? {})).toMatchObject([
        { filePath, dirtyDraftContent: 'typed' }
      ])
      store.setState({ editorDrafts: { [filePath]: 'typed more' } })
      expect(Object.values(patches[1]?.draftsSet ?? {})).toMatchObject([
        { filePath, dirtyDraftContent: 'typed more' }
      ])
    } finally {
      stop()
    }
  })

  it('uses the current freeze when saving after installation and backend replacement', async () => {
    setPureClientPartitionFrozen(ENV_ID, true)
    let notify!: (e: { environmentId: string; frozen: boolean }) => void
    const read = Promise.withResolvers<string[]>()
    let snapshot = read.promise
    const { store, stop, patches, backend } = setup(withTypedDraft(makeBaseState()), {
      listPureClientFrozen: () => snapshot,
      onPureClientFrozenChanged: (f: typeof notify) => {
        notify = f
      }
    })
    try {
      notify({ environmentId: 'other', frozen: true })
      notify({ environmentId: 'thawed', frozen: false })
      read.resolve(['thawed'])
      await read.promise
      await Promise.resolve()
      expect(listFrozenPureClientEnvironments()).toEqual(['other'])
      snapshot = Promise.resolve([ENV_ID])
      backend(false)
      backend(true)
      await snapshot
      await Promise.resolve()
      expect(listFrozenPureClientEnvironments()).toEqual([ENV_ID])
      store.setState({ editorDrafts: { [filePath]: 'replacement' } })
      await flushPureClientDesktopOverlays()
      expect(Object.values(patches.at(-1)?.draftsSet ?? {})[0]?.dirtyDraftContent).toBe(
        'replacement'
      )
    } finally {
      stop()
    }
  })

  it.each([
    'discard',
    'save newer',
    'keep',
    'unlisted',
    'return',
    'retry',
    'late retry',
    'twice',
    'remove',
    'failed removal'
  ] as const)('finishes handing off a failed draft after backend loss (%s)', async (action) => {
    const entry = newOverlayEntry()
    const key = pureClientDraftTabKey(WORKTREE_ID, filePath)
    const first = Promise.withResolvers<boolean>()
    const retry = Promise.withResolvers<boolean>()
    let failing = true
    let failRemoval = action === 'failed removal'
    let retrying = action === 'retry' || action === 'late retry'
    let listed = true
    const { store, backend, stop } = setup(withTypedDraft(makeBaseState()), {
      listPureClientFrozen: async () => (listed ? [ENV_ID] : []),
      savePureClientDesktopOverlay: async (_: string, patch: PureClientDesktopOverlayPatch) => {
        if (failing) {
          return first.promise
        }
        if (retrying && patch.draftsSet) {
          return retry.promise
        }
        if (failRemoval && patch.draftsRemove) {
          failRemoval = false
          return false
        }
        applyOverlayPatchToEntry(entry, 'A', patch, () => true, { draft: () => true })
        return true
      }
    })
    const controller = createPureClientFreezeController(ENV_ID, store.getState)
    try {
      controller.setLive(true)
      setPureClientPartitionFrozen(ENV_ID, true)
      await new Promise<void>((resolve) => setImmediate(resolve))
      store.setState({ openFiles: [], editorDrafts: {} })
      backend(false)
      controller.setLive(false)
      first.resolve(false)
      await new Promise<void>((resolve) => setImmediate(resolve))
      failing = false
      listed = action !== 'unlisted'
      backend(true)
      await new Promise<void>((resolve) => setImmediate(resolve))
      expect(pendingHandovers(ENV_ID).size).toBe(1)
      if (action === 'twice') {
        backend(false)
        backend(true)
        await new Promise<void>((resolve) => setImmediate(resolve))
        expect(pendingHandovers(ENV_ID).size).toBe(1)
      }
      if (action === 'return') {
        store.setState({
          ...withTypedDraft(makeBaseState()),
          editorDrafts: { [filePath]: 'returned' }
        })
      }
      if (action === 'remove') {
        setPureClientPartitionFrozen(ENV_ID, false)
        forgetTextsHadOf(ENV_ID)
        entry.byWindow = {}
        setPureClientPartitionFrozen(ENV_ID, true)
      }
      if (retrying) {
        if (action === 'late retry') {
          controller.setLive(true)
        }
        retrying = false
        retry.resolve(false)
        await new Promise<void>((resolve) => setImmediate(resolve))
      }
      if (!listed) {
        expect(listFrozenPureClientEnvironments()).toEqual([])
        setPureClientPartitionFrozen(ENV_ID, true)
      }
      controller.setLive(true)
      await flushPureClientDesktopOverlays()
      await flushPureClientDesktopOverlays()
      expect(pendingHandovers(ENV_ID).size).toBe(0)
      if (action === 'return' || action === 'remove') {
        expect(entry.byWindow.A?.drafts[key]?.dirtyDraftContent).toBe(
          action === 'return' ? 'returned' : undefined
        )
        return
      }
      const moved = Object.values(entry.byWindow).find((bucket) => bucket.drafts[key])?.drafts[key]
      expect(entry.byWindow.A?.drafts[key]).toBeUndefined()
      expect(moved?.dirtyDraftContent).toBe('typed')
      const draft = { ...moved!, startedHere: undefined }
      const receive = (patch: PureClientDesktopOverlayPatch) =>
        applyOverlayPatchToEntry(entry, 'B', patch, () => true)
      receive({ draftsSet: { [key]: draft } })
      if (action === 'save newer') {
        receive({ draftsSet: { [key]: { ...draft, dirtyDraftContent: 'newer' } } })
      }
      if (action === 'discard' || action === 'save newer') {
        receive({ draftsRemove: [key], draftsEnded: [key] })
      }
      expect(
        Object.values(entry.byWindow).flatMap(
          (bucket) => bucket.drafts[key]?.dirtyDraftContent ?? []
        )
      ).toEqual(action === 'discard' || action === 'save newer' ? [] : ['typed'])
    } finally {
      controller.close()
      stop()
    }
  })

  it('retries the latest offline text through the surviving saver before a frame takes its tab', async () => {
    let fail = true
    const saved: PureClientDesktopOverlayPatch[] = []
    const { store, backend, stop } = setup(makeBaseState(), {
      savePureClientDesktopOverlay: async (_: string, patch: PureClientDesktopOverlayPatch) => {
        if (fail) {
          throw new Error('write failed')
        }
        saved.push(patch)
        return true
      }
    })
    try {
      const original = createPureClientFreezeController(ENV_ID, store.getState)
      original.settle(true, false)
      setPureClientPartitionFrozen(ENV_ID, true)
      backend(false)
      original.close()
      store.setState(withTypedDraft(store.getState()))
      expect(await flushPureClientDesktopOverlays()).toBe(false)
      backend(true)
      expect(
        await Promise.all([flushPureClientDesktopOverlays(), flushPureClientDesktopOverlays()])
      ).toEqual([false, false])
      fail = false
      store.setState({ editorDrafts: { [filePath]: 'latest' } })
      expect(await flushPureClientDesktopOverlays()).toBe(true)
      expect(Object.values(saved.at(-1)?.draftsSet ?? {})).toMatchObject([
        { dirtyDraftContent: 'latest', startedHere: true }
      ])
      const next = createPureClientFreezeController(ENV_ID, store.getState)
      next.settle(true, false)
      store.setState(makeBaseState())
      await flushPureClientDesktopOverlays()
      expect(saved.at(-1)?.draftsRemove).toEqual([pureClientDraftTabKey(WORKTREE_ID, filePath)])
      next.close()
    } finally {
      stop()
    }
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
