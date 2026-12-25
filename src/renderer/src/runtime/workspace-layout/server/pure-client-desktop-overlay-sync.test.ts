import { afterEach, describe, expect, it, vi } from 'vitest'
import { toRuntimeExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { BrowserPageAnnotation } from '../../../../../shared/browser/element-grab/browser-grab-types'
import type { BrowserPage } from '../../../../../shared/browser/workspaces/browser-workspace-types'
import type { PureClientDesktopOverlayPatch } from '../../../../../shared/workspace-session/pure-client-desktop-overlay'
import type { AppState } from '@/store/types'
import { pureClientDraftTabKey } from '../../../../../shared/workspace-session/pure-client-desktop-overlay'
import type { PersistedOpenFile } from '../../../../../shared/workspace-session/workspace-session-state-types'
import { recoveredDraftPatches } from './pure-client-desktop-overlay-diff'
import { createPureClientDesktopOverlaySync } from './pure-client-desktop-overlay-sync'
import {
  createPureClientFreezeController,
  flushPureClientDesktopOverlays
} from './pure-client-freeze-controller'

const ENV_ID = 'env-overlay-sync'
const HOST_ID = toRuntimeExecutionHostId(ENV_ID)
const REPO_ID = 'repo-remote'
const WORKTREE_ID = `${REPO_ID}::/srv/ws-1`
const BROWSER_TAB_ID = 'browser-tab-1'
const PAGE_ID = 'page-1'

function makeAnnotation(id: string, comment: string): BrowserPageAnnotation {
  const rect = { x: 0, y: 0, width: 100, height: 24 }
  return {
    id,
    browserPageId: PAGE_ID,
    comment,
    intent: 'fix',
    priority: 'important',
    createdAt: '2026-12-11T00:00:00.000Z',
    payload: {
      page: {
        sanitizedUrl: 'https://example.com',
        title: 'Example',
        viewportWidth: 1280,
        viewportHeight: 800,
        scrollX: 0,
        scrollY: 0,
        devicePixelRatio: 1,
        capturedAt: '2026-12-11T00:00:00.000Z'
      },
      target: {
        tagName: 'button',
        selector: 'button.save',
        textSnippet: 'Save',
        htmlSnippet: '<button class="save">Save</button>',
        attributes: {},
        accessibility: {
          role: 'button',
          accessibleName: 'Save',
          ariaLabel: null,
          ariaLabelledBy: null
        },
        rectViewport: rect,
        rectPage: rect,
        computedStyles: {
          display: 'inline-block',
          position: 'static',
          width: '100px',
          height: '24px',
          margin: '0px',
          padding: '0px',
          color: 'rgb(0, 0, 0)',
          backgroundColor: 'rgb(255, 255, 255)',
          border: '0px none',
          borderRadius: '0px',
          fontFamily: 'sans-serif',
          fontSize: '14px',
          fontWeight: '400',
          lineHeight: '20px',
          textAlign: 'left',
          zIndex: 'auto'
        }
      },
      nearbyText: [],
      ancestorPath: [],
      screenshot: null
    }
  }
}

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

function annotationsOf(patch: PureClientDesktopOverlayPatch): unknown {
  const page = patch.browserPagesSet?.[BROWSER_TAB_ID]?.[0]
  return page && 'annotations' in page ? page.annotations : undefined
}

describe('createPureClientDesktopOverlaySync', () => {
  it('syncs and flushes annotation-only and handle-only browser overlay changes', () => {
    const patches: PureClientDesktopOverlayPatch[] = []
    const overlaySync = createPureClientDesktopOverlaySync(ENV_ID, {
      debounceMs: 0,
      sendPatch: (_envId, patch) => {
        patches.push(patch)
      }
    })

    const initial = makeBaseState()
    overlaySync.sync(initial, true)
    expect(patches).toHaveLength(1)
    expect(annotationsOf(patches[0])).toBeUndefined()

    // Only browserAnnotationsByPageId changes: sync() must not return early.
    const note1 = makeAnnotation('ann-1', 'first note')
    const afterSyncEdit: AppState = {
      ...initial,
      browserAnnotationsByPageId: { [PAGE_ID]: [note1] }
    }
    overlaySync.sync(afterSyncEdit)
    expect(patches).toHaveLength(2)
    expect(annotationsOf(patches[1])).toEqual([note1])

    // Only browserAnnotationsByPageId changes before flush(): flush() must send it.
    const note2 = makeAnnotation('ann-1', 'updated note')
    const afterFlushEdit: AppState = {
      ...afterSyncEdit,
      browserAnnotationsByPageId: { [PAGE_ID]: [note2] }
    }
    overlaySync.flush(afterFlushEdit)
    expect(patches).toHaveLength(3)
    expect(annotationsOf(patches[2])).toEqual([note2])

    // Only remoteBrowserPageHandlesByPageId changes: sync() must remove the now host-backed tab.
    const afterHandleChange: AppState = {
      ...afterFlushEdit,
      remoteBrowserPageHandlesByPageId: {
        [PAGE_ID]: { environmentId: ENV_ID, remotePageId: 'remote-1' }
      }
    }
    overlaySync.sync(afterHandleChange)
    expect(patches).toHaveLength(4)
    expect(patches[3].browserPagesRemove).toEqual([BROWSER_TAB_ID])
  })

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
    ).toMatchObject({ draftsRemove: [KEY], draftsEnded: [KEY] })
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
      return { atOnce, last: patches.at(-1) }
    }
    expect(sentAfter(base)).toEqual({ atOnce: undefined, last: { draftsRemove: [KEY] } })
    // The window may close with the tab, so it cannot wait.
    const ended = { draftsRemove: [KEY], draftsEnded: [KEY] }
    expect(sentAfter(clean, base)).toEqual({ atOnce: ended, last: ended })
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
