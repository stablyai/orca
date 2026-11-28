import { describe, expect, it } from 'vitest'
import type { RuntimeMobileSessionBrowserTab } from '../../../../shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import type { RuntimeMobileSessionTabsSnapshot } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { withMainRowFacts, type MainSessionTabRows } from './main-session-tab-rows'

function browser(fields: Partial<RuntimeMobileSessionBrowserTab>): RuntimeMobileSessionBrowserTab {
  return {
    type: 'browser',
    id: 'tab-1',
    title: 'Browser',
    browserWorkspaceId: 'browser-1',
    browserPageId: null,
    url: 'about:blank',
    loading: false,
    canGoBack: false,
    canGoForward: false,
    isActive: false,
    ...fields
  }
}

const projected: MainSessionTabRows = {
  worktree: 'ws',
  activeGroupId: 'group-1',
  activeTabId: 'tab-1',
  activeTabType: 'browser',
  tabGroups: [{ id: 'group-1', activeTabId: 'tab-1', tabOrder: ['tab-1'] }],
  tabs: [browser({ color: '#00ff00', isPinned: true, isActive: true })]
}

describe('main session tab rows', () => {
  it("takes a page's live state but keeps main's tab id, color, pin and selection", () => {
    const live = browser({
      id: 'window-row',
      url: 'https://example.com',
      faviconUrl: 'https://example.com/favicon.ico',
      audible: true,
      color: '#ff0000',
      isPinned: false,
      isActive: false
    })
    const rows = withMainRowFacts(projected, {
      windowView: { activeGroupId: 'group-1', browserRows: [live] },
      held: undefined,
      keepsRuntimePage: () => false
    })
    expect(rows.tabs[0]).toMatchObject({
      id: 'tab-1',
      url: 'https://example.com',
      faviconUrl: 'https://example.com/favicon.ico',
      audible: true,
      color: '#00ff00',
      isPinned: true,
      isActive: true
    })
  })

  it('keeps a page the runtime runs that the layout never lists, in the group it stood in', () => {
    const clientPage = browser({
      id: 'client-page',
      browserWorkspaceId: 'client-browser',
      browserPageId: 'page-9',
      placement: {
        kind: 'client',
        browserHostClientId: 'desktop-2',
        browserHostGeneration: 1,
        pageHostGeneration: 1
      }
    })
    const held: RuntimeMobileSessionTabsSnapshot = {
      ...projected,
      publicationEpoch: 'headless:1',
      snapshotVersion: 3,
      tabGroups: [{ id: 'group-1', activeTabId: 'tab-1', tabOrder: ['tab-1', 'client-page'] }],
      tabs: [projected.tabs[0]!, clientPage]
    }
    const rows = withMainRowFacts(projected, {
      windowView: null,
      held,
      keepsRuntimePage: (row) => row.placement?.kind === 'client'
    })
    expect(rows.tabs.map((row) => row.id)).toEqual(['tab-1', 'client-page'])
    expect(rows.tabGroups?.[0]?.tabOrder).toEqual(['tab-1', 'client-page'])
    // A page the runtime no longer runs is not kept.
    const dropped = withMainRowFacts(projected, {
      windowView: null,
      held,
      keepsRuntimePage: () => false
    })
    expect(dropped.tabs.map((row) => row.id)).toEqual(['tab-1'])
  })

  it('places a kept page with no listed row before it first, in rows and group alike', () => {
    const clientPage = browser({ id: 'client-page', browserWorkspaceId: 'client-browser' })
    const held: RuntimeMobileSessionTabsSnapshot = {
      ...projected,
      publicationEpoch: 'headless:1',
      snapshotVersion: 3,
      tabGroups: [{ id: 'group-1', activeTabId: 'tab-1', tabOrder: ['client-page', 'tab-1'] }],
      tabs: [clientPage, projected.tabs[0]!]
    }
    const rows = withMainRowFacts(projected, {
      windowView: null,
      held,
      keepsRuntimePage: (row) => row.id === 'client-page'
    })
    expect(rows.tabs.map((row) => row.id)).toEqual(['client-page', 'tab-1'])
    expect(rows.tabGroups?.[0]?.tabOrder).toEqual(['client-page', 'tab-1'])
  })
})
