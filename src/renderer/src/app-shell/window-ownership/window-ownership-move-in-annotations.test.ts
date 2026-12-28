// Regression test for #88854: prevents browser/HTML preview review annotations created in a
// detached window from silently disappearing when the tab moves back into an active Main Window.
import { describe, expect, it, vi } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { getDefaultWorkspaceSession } from '#shared/orca-profiles/constants'
import {
  MAIN_WINDOW_KEY,
  workspaceIdentityOf,
  type WindowOwnershipSnapshot
} from '#shared/window-ownership/window-claims'
import type { BrowserPageAnnotation } from '#shared/browser/element-grab/browser-grab-types'
import type {
  PersistedBrowserPage,
  WorkspaceSessionState
} from '#shared/workspace-session/workspace-session-state-types'
import type { AppState } from '@/store/types'
import { applyMovedInSessionRehydration } from './window-ownership-move-in-apply'

const WS_KEY = 'repo-1::/work/repo-1/main'
const WS_IDENTITY = workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, WS_KEY)

function makeAnnotation(id: string, pageId: string, comment: string): BrowserPageAnnotation {
  return {
    id,
    browserPageId: pageId,
    comment,
    intent: 'change',
    priority: 'important',
    createdAt: '2026-12-28T09:00:00.000Z',
    payload: {
      page: {
        sanitizedUrl: 'http://localhost/report.html',
        title: 'Report',
        viewportWidth: 1200,
        viewportHeight: 800,
        scrollX: 0,
        scrollY: 0,
        devicePixelRatio: 1,
        capturedAt: '2026-12-28T09:00:00.000Z'
      },
      target: {
        tagName: 'div',
        selector: '#summary',
        textSnippet: 'Summary',
        htmlSnippet: '<div id="summary">Summary</div>',
        attributes: {},
        accessibility: {
          role: null,
          accessibleName: null,
          ariaLabel: null,
          ariaLabelledBy: null
        },
        rectViewport: { x: 0, y: 0, width: 100, height: 40 },
        rectPage: { x: 0, y: 0, width: 100, height: 40 },
        computedStyles: {
          display: 'block',
          position: 'static',
          width: '100px',
          height: '40px',
          margin: '0px',
          padding: '0px',
          color: 'rgb(0, 0, 0)',
          backgroundColor: 'rgba(0, 0, 0, 0)',
          border: 'none',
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

function makePersistedPage(
  id: string,
  workspaceId: string,
  annotations?: BrowserPageAnnotation[]
): PersistedBrowserPage {
  return {
    id,
    workspaceId,
    worktreeId: WS_KEY,
    url: 'http://localhost/report.html',
    title: 'Report',
    loading: false,
    faviconUrl: null,
    canGoBack: false,
    canGoForward: false,
    loadError: null,
    createdAt: 100,
    ...(annotations ? { annotations } : {})
  }
}

function makeActiveMainStore(initial?: {
  browserPagesByWorkspace?: AppState['browserPagesByWorkspace']
  browserAnnotationsByPageId?: AppState['browserAnnotationsByPageId']
}) {
  const state = {
    activeWorktreeId: WS_KEY,
    tabsByWorktree: {
      [WS_KEY]: [
        {
          id: 'term-1',
          ptyId: 'pty-1',
          worktreeId: WS_KEY,
          title: 'Claude',
          customTitle: null,
          color: null,
          sortOrder: 0,
          createdAt: 100
        }
      ]
    },
    groupsByWorktree: {
      [WS_KEY]: [
        {
          id: 'group-main',
          worktreeId: WS_KEY,
          tabOrder: ['term-1'],
          activeTabId: 'term-1'
        }
      ]
    },
    activeGroupIdByWorktree: { [WS_KEY]: 'group-main' },
    ptyIdsByTabId: { 'term-1': ['pty-1'] },
    terminalLayoutsByTabId: {},
    localOnlyScrollbackByTabId: {},
    strandedEditorDrafts: {},
    browserPagesByWorkspace: initial?.browserPagesByWorkspace ?? {},
    browserAnnotationsByPageId: initial?.browserAnnotationsByPageId ?? {},
    markdownFrontmatterVisible: {},
    lastVisitedAtByWorktreeId: {},
    hydrateWorkspaceSession: vi.fn(),
    hydrateEditorSession: vi.fn(),
    hydrateTabsSession: vi.fn(),
    hydrateBrowserSession: vi.fn(),
    setTabLocalOnlyScrollback: vi.fn(),
    setTabLayout: vi.fn(),
    activateTab: vi.fn(),
    focusGroup: vi.fn()
  }
  const setState = vi.fn((patch: Partial<AppState>) => {
    Object.assign(state, patch)
  })
  return {
    state,
    setState,
    store: {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double supplies only the AppState fields read by applyMovedInSessionRehydration.
      getState: () => state as unknown as AppState,
      setState
    }
  }
}

function makeSessionWithBrowserPreview(
  bwId: string,
  page: PersistedBrowserPage
): WorkspaceSessionState {
  return {
    ...getDefaultWorkspaceSession(),
    browserTabsByWorktree: {
      [WS_KEY]: [
        {
          id: bwId,
          worktreeId: WS_KEY,
          url: page.url,
          title: page.title,
          loading: false,
          faviconUrl: null,
          canGoBack: false,
          canGoForward: false,
          loadError: null,
          createdAt: 100,
          activePageId: page.id,
          pageIds: [page.id]
        }
      ]
    },
    browserPagesByWorkspace: {
      [bwId]: [page]
    }
  }
}

describe('applyMovedInSessionRehydration browser preview annotations (#88854)', () => {
  const snapshot: WindowOwnershipSnapshot = {
    claims: [],
    ownerByWorkspace: { [WS_IDENTITY]: MAIN_WINDOW_KEY }
  }
  const entries = [{ identity: WS_IDENTITY, workspaceKey: WS_KEY }]

  it('restores saved annotations into browserAnnotationsByPageId and strips them from browserPagesByWorkspace', () => {
    const note = makeAnnotation('ann-1', 'page-html', 'Fix header spacing')
    const session = makeSessionWithBrowserPreview(
      'bw-html',
      makePersistedPage('page-html', 'bw-html', [note])
    )
    const { state, store } = makeActiveMainStore()

    applyMovedInSessionRehydration({
      store,
      isRuntimePartition: false,
      snapshot,
      entries,
      stillOwned: [WS_KEY],
      session
    })

    expect(state.browserAnnotationsByPageId['page-html']).toEqual([note])
    expect(state.browserPagesByWorkspace['bw-html']).toHaveLength(1)
    expect('annotations' in state.browserPagesByWorkspace['bw-html'][0]).toBe(false)
  })

  it('restores saved annotations even when frame hydration already populated browserPagesByWorkspace, without clobbering existing local notes', () => {
    const movedNote = makeAnnotation('ann-moved', 'page-html', 'Moved back from tab window')
    const existingLocalNote = makeAnnotation('ann-local', 'page-other', 'Local unsaved note')
    const pageRecord = makePersistedPage('page-html', 'bw-html')
    const session = makeSessionWithBrowserPreview(
      'bw-html',
      makePersistedPage('page-html', 'bw-html', [movedNote])
    )
    const { state, store } = makeActiveMainStore({
      browserPagesByWorkspace: { 'bw-html': [pageRecord] },
      browserAnnotationsByPageId: { 'page-other': [existingLocalNote] }
    })

    applyMovedInSessionRehydration({
      store,
      isRuntimePartition: false,
      snapshot,
      entries,
      stillOwned: [WS_KEY],
      session
    })

    expect(state.browserAnnotationsByPageId['page-html']).toEqual([movedNote])
    expect(state.browserAnnotationsByPageId['page-other']).toEqual([existingLocalNote])
  })
})
