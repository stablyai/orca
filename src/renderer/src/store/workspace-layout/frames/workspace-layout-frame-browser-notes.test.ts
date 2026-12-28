import { expect, it } from 'vitest'
import type { BrowserPageAnnotation } from '#shared/browser/element-grab/browser-grab-types'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { getDefaultWorkspaceSession } from '#shared/orca-profiles/constants'
import { loadWorkspaceLayoutWithoutReport } from '#shared/workspace-layout/persistence/workspace-layout-load'
import { nameBasedLoadContext } from '#shared/workspace-layout/persistence/workspace-layout-minted-ids'
import {
  publishWorkspaceLayout,
  type PublishedWorkspaceLayout
} from '#shared/workspace-layout/published-layout/workspace-layout-published'
import type { WorkspaceSessionState } from '#shared/workspace-session/workspace-session-state-types'
import {
  fullLayoutFrameBuildPatch,
  workspaceLayoutFrameBuildPatch
} from '@/runtime/workspace-layout/frames/workspace-layout-frame-builds'
import { createTestStore } from '../../testing/app-store-test-fixture'
import { NO_HELD_TABS } from './workspace-layout-frame-held-tabs'

const WORKSPACE = 'repo-a::/ws/alpha'
const URL = 'http://localhost/report.html'
const RECT = { x: 0, y: 0, width: 100, height: 40 }
const HOLDS = {
  keepsTerminalLayout: () => false,
  newRowFields: () => null,
  held: NO_HELD_TABS,
  hidesHosted: 'desktopOnly'
} as const

function note(comment: string): BrowserPageAnnotation {
  return {
    id: comment,
    browserPageId: 'page-1',
    comment,
    intent: 'change',
    priority: 'important',
    createdAt: '2026-12-28T09:00:00.000Z',
    payload: {
      page: {
        sanitizedUrl: URL,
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
        rectViewport: RECT,
        rectPage: RECT,
        computedStyles: {
          display: 'block',
          position: 'static',
          width: '100px',
          height: '40px',
          margin: '0px',
          padding: '0px',
          color: 'black',
          backgroundColor: 'white',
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

/** The preview tab's layout as main publishes it whole to the window the tab arrives in. */
function previewLayout(annotations: BrowserPageAnnotation[]): PublishedWorkspaceLayout {
  const chrome = {
    worktreeId: WORKSPACE,
    url: URL,
    title: 'Report',
    loading: false,
    faviconUrl: null,
    canGoBack: false,
    canGoForward: false,
    loadError: null,
    createdAt: 100
  }
  const browserPagesByWorkspace = {
    preview: [{ ...chrome, id: 'page-1', workspaceId: 'preview', annotations }]
  }
  const session: WorkspaceSessionState = {
    ...getDefaultWorkspaceSession(),
    browserTabsByWorktree: {
      [WORKSPACE]: [{ ...chrome, id: 'preview', activePageId: 'page-1', pageIds: ['page-1'] }]
    },
    browserPagesByWorkspace,
    unifiedTabs: {
      [WORKSPACE]: [
        {
          id: 'tab-1',
          entityId: 'preview',
          groupId: 'group-1',
          worktreeId: WORKSPACE,
          contentType: 'browser',
          label: 'Report',
          customLabel: null,
          color: null,
          sortOrder: 0,
          createdAt: 100
        }
      ]
    },
    tabGroups: {
      [WORKSPACE]: [
        { id: 'group-1', worktreeId: WORKSPACE, activeTabId: 'tab-1', tabOrder: ['tab-1'] }
      ]
    },
    tabGroupLayouts: { [WORKSPACE]: { type: 'leaf', groupId: 'group-1' } }
  }
  const { layout } = loadWorkspaceLayoutWithoutReport(
    LOCAL_EXECUTION_HOST_ID,
    session,
    nameBasedLoadContext()
  )
  return {
    ...publishWorkspaceLayout(layout.workspaces[WORKSPACE]!, LOCAL_EXECUTION_HOST_ID),
    browserPagesByWorkspace
  }
}

it('a preview tab that comes back shows the notes changed in the other window, not lost or stale ones', () => {
  const store = createTestStore()
  const arrive = (annotations: BrowserPageAnnotation[]): void =>
    store.setState(
      fullLayoutFrameBuildPatch(
        store.getState(),
        { [WORKSPACE]: previewLayout(annotations) },
        [WORKSPACE],
        HOLDS
      )
    )
  arrive([note('first')])
  expect(store.getState().browserAnnotationsByPageId['page-1']).toEqual([note('first')])

  store.setState(workspaceLayoutFrameBuildPatch(store.getState(), {}, [WORKSPACE], HOLDS))
  expect(store.getState().browserAnnotationsByPageId).toEqual({})

  arrive([note('second')])
  expect(store.getState().browserAnnotationsByPageId['page-1']).toEqual([note('second')])

  // A later frame of a tab this window already shows must not undo its own unsaved note.
  store.getState().addBrowserPageAnnotation(note('third'))
  arrive([note('second')])
  expect(store.getState().browserAnnotationsByPageId['page-1']).toEqual([
    note('second'),
    note('third')
  ])
})
