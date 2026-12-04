import { describe, expect, it } from 'vitest'
import { BLANK_BROWSER_TAB_STATE } from '../../../../../shared/workspace-layout/persistence/workspace-layout-beside'
import type { PublishedWorkspaceLayout } from '../../../../../shared/workspace-layout/published-layout/workspace-layout-published'
import type { PersistedBrowserPage } from '../../../../../shared/workspace-session/workspace-session-state-types'
import { withFrameBrowserHydration } from './frame-browser-hydration'

const WS_ID = 'repo-a::/work/wt-1'
const TAB_ID = 'browser-ws-1'
const PAGE_ID = 'browser-page-1'
const MOVED_URL = 'http://127.0.0.1:41234/step/2'

describe('withFrameBrowserHydration', () => {
  const movedPage: PersistedBrowserPage = {
    id: PAGE_ID,
    workspaceId: TAB_ID,
    worktreeId: WS_ID,
    url: MOVED_URL,
    title: 'Step 2',
    loading: false,
    faviconUrl: null,
    canGoBack: false,
    canGoForward: false,
    loadError: null,
    createdAt: 1
  }

  const layout: PublishedWorkspaceLayout = {
    worktreeId: WS_ID,
    groups: [],
    tabs: [],
    editorFiles: [],
    browserTabs: [{ id: TAB_ID, pageIds: [PAGE_ID], createdAt: 1 }],
    browserTabStates: {
      [TAB_ID]: {
        ...BLANK_BROWSER_TAB_STATE,
        url: MOVED_URL,
        title: 'Step 2',
        activePageId: PAGE_ID
      }
    },
    browserPagesByWorkspace: {
      [TAB_ID]: [movedPage]
    }
  }

  it('hydrates URL and pages for a cold receiving window without overwriting existing local browser state', () => {
    const coldHydrated = withFrameBrowserHydration(
      { tabLabels: {}, terminalRows: {}, scrollback: {}, browserTabs: {} },
      { [WS_ID]: layout }
    )
    expect(coldHydrated.browserTabs[WS_ID]?.[TAB_ID]?.url).toBe(MOVED_URL)
    expect(coldHydrated.browserPagesByWorkspace?.[TAB_ID]?.[0]?.url).toBe(MOVED_URL)

    const localUrl = 'http://127.0.0.1:41234/step/3'
    const warmHydrated = withFrameBrowserHydration(
      {
        tabLabels: {},
        terminalRows: {},
        scrollback: {},
        browserTabs: { [WS_ID]: { [TAB_ID]: { ...BLANK_BROWSER_TAB_STATE, url: localUrl } } },
        browserPagesByWorkspace: { [TAB_ID]: [{ ...movedPage, url: localUrl }] }
      },
      { [WS_ID]: layout }
    )
    expect(warmHydrated.browserTabs[WS_ID]?.[TAB_ID]?.url).toBe(localUrl)
    expect(warmHydrated.browserPagesByWorkspace?.[TAB_ID]?.[0]?.url).toBe(localUrl)
  })
})
