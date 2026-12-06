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
  // No live guest: the saved row stands.
  const NO_PAGE = { certificateFailure: null }
  const own = { runtimePageIds: () => new Set<string>(), livePage: () => NO_PAGE }

  it("a window page takes main's own page fields; a held row never freezes its saved state", () => {
    const stale = browser({ url: 'https://old.example.com', title: 'Old', audible: true })
    const held: RuntimeMobileSessionTabsSnapshot = {
      ...projected,
      publicationEpoch: 'gen-1',
      snapshotVersion: 3,
      tabs: [stale]
    }
    const savedRow = browser({
      color: '#00ff00',
      isPinned: true,
      isActive: true,
      url: 'https://new.example.com',
      faviconUrl: 'https://new.example.com/saved.ico'
    })
    const saved: MainSessionTabRows = { ...projected, tabs: [savedRow] }
    const rows = withMainRowFacts(saved, {
      ...own,
      windowView: null,
      held,
      keepsRuntimePage: () => true,
      livePage: () => ({ ...NO_PAGE, audioMuted: true })
    })
    expect(rows.tabs[0]).toEqual({
      ...savedRow,
      faviconUrl: 'https://new.example.com/saved.ico',
      certificateFailure: null,
      audioMuted: true
    })
  })

  it("a runtime page takes its held row's live state but keeps main's tab id, color, pin and selection", () => {
    const live = browser({
      id: 'runtime-row',
      browserPageId: 'page-1',
      url: 'https://example.com',
      faviconUrl: 'https://example.com/favicon.ico',
      audible: true,
      color: '#ff0000',
      isPinned: false,
      isActive: false
    })
    const held: RuntimeMobileSessionTabsSnapshot = {
      ...projected,
      publicationEpoch: 'headless:1',
      snapshotVersion: 3,
      tabs: [live]
    }
    const rows = withMainRowFacts(projected, {
      ...own,
      windowView: null,
      held,
      keepsRuntimePage: () => false,
      runtimePageIds: () => new Set(['browser-1'])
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

  it('a live page with no icon yet shows none, never the saved one from before it navigated', () => {
    const saved = browser({ faviconUrl: 'https://old.example.com/icon.ico' })
    const rows = withMainRowFacts(
      { ...projected, tabs: [saved] },
      {
        ...own,
        windowView: null,
        held: undefined,
        keepsRuntimePage: () => false,
        livePage: () => ({ ...NO_PAGE, faviconUrl: null, url: 'https://new.example.com' })
      }
    )
    expect(rows.tabs[0]).toMatchObject({ faviconUrl: null, url: 'https://new.example.com' })
  })

  it('matches a desktop-saved runtime tab to its held row by page, once', () => {
    // A saved tab names its page apart from itself; the runtime's own row names both by the page.
    const savedTab = browser({ browserWorkspaceId: 'tab-record', browserPageId: 'page-7' })
    const runtimeRow = browser({
      id: 'page-7',
      browserWorkspaceId: 'page-7',
      browserPageId: 'page-7',
      url: 'https://live.example.com',
      loading: true
    })
    const held: RuntimeMobileSessionTabsSnapshot = {
      ...projected,
      publicationEpoch: 'headless:1',
      snapshotVersion: 3,
      tabs: [runtimeRow]
    }
    const rows = withMainRowFacts(
      { ...projected, tabs: [savedTab] },
      {
        ...own,
        windowView: null,
        held,
        keepsRuntimePage: () => true,
        runtimePageIds: () => new Set(['page-7'])
      }
    )
    expect(rows.tabs).toHaveLength(1)
    expect(rows.tabs[0]).toMatchObject({
      id: 'tab-1',
      browserWorkspaceId: 'tab-record',
      url: 'https://live.example.com',
      loading: true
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
      ...own,
      windowView: null,
      held,
      keepsRuntimePage: (row) => row.placement?.kind === 'client'
    })
    expect(rows.tabs.map((row) => row.id)).toEqual(['tab-1', 'client-page'])
    expect(rows.tabGroups?.[0]?.tabOrder).toEqual(['tab-1', 'client-page'])
    // A page the runtime no longer runs is not kept.
    const dropped = withMainRowFacts(projected, {
      ...own,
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
      ...own,
      windowView: null,
      held,
      keepsRuntimePage: (row) => row.id === 'client-page'
    })
    expect(rows.tabs.map((row) => row.id)).toEqual(['client-page', 'tab-1'])
    expect(rows.tabGroups?.[0]?.tabOrder).toEqual(['client-page', 'tab-1'])
  })
})

describe('browser tab references', () => {
  it('keeps the layout identity and takes only the target runtime page mapping', () => {
    const layout = browser({
      id: 'layout-tab',
      browserPageId: 'mirror-page',
      tabReference: { unifiedTabId: 'layout-tab', kind: 'browser', browserPageId: 'mirror-page' }
    })
    const live = browser({
      id: 'runtime-row',
      browserWorkspaceId: 'browser-1',
      browserPageId: 'remote-page',
      tabReference: { unifiedTabId: 'runtime-row', kind: 'browser', browserPageId: 'remote-page' }
    })
    const rows = withMainRowFacts(
      { ...projected, tabs: [layout] },
      {
        windowView: null,
        held: { ...projected, publicationEpoch: 'headless:1', snapshotVersion: 1, tabs: [live] },
        keepsRuntimePage: () => false,
        runtimePageIds: () => new Set(['browser-1']),
        livePage: () => ({ certificateFailure: null })
      }
    )
    expect(rows.tabs[0]?.tabReference).toEqual({
      unifiedTabId: 'layout-tab',
      kind: 'browser',
      browserPageId: 'remote-page'
    })
  })

  it('keeps a confirmed layout page id when the runtime row has no reference', () => {
    const layout = browser({
      tabReference: { unifiedTabId: 'tab-1', kind: 'browser', browserPageId: 'confirmed-page' }
    })
    const live = browser({ id: 'runtime-row', browserPageId: 'mirror-page' })
    const rows = withMainRowFacts(
      { ...projected, tabs: [layout] },
      {
        windowView: null,
        held: { ...projected, publicationEpoch: 'headless:1', snapshotVersion: 1, tabs: [live] },
        keepsRuntimePage: () => false,
        runtimePageIds: () => new Set(['browser-1']),
        livePage: () => ({ certificateFailure: null })
      }
    )
    expect(rows.tabs[0]?.tabReference).toEqual({
      unifiedTabId: 'tab-1',
      kind: 'browser',
      browserPageId: 'confirmed-page'
    })
  })

  it('omits an unconfirmed remote page mapping without inventing a layout reference', () => {
    const layout = browser({ tabReference: { unifiedTabId: 'tab-1', kind: 'browser' } })
    const live = browser({ id: 'runtime-row', browserPageId: 'mirror-page' })
    const rows = withMainRowFacts(
      { ...projected, tabs: [layout] },
      {
        windowView: null,
        held: { ...projected, publicationEpoch: 'headless:1', snapshotVersion: 1, tabs: [live] },
        keepsRuntimePage: () => false,
        runtimePageIds: () => new Set(['browser-1']),
        livePage: () => ({ certificateFailure: null })
      }
    )
    expect(rows.tabs[0]?.tabReference).toEqual({
      unifiedTabId: 'tab-1',
      kind: 'browser',
      browserPageId: null
    })
    expect(
      withMainRowFacts(
        { ...projected, tabs: [browser({})] },
        {
          windowView: null,
          held: undefined,
          keepsRuntimePage: () => false,
          runtimePageIds: () => new Set(),
          livePage: () => ({ certificateFailure: null })
        }
      ).tabs[0]?.tabReference
    ).toBeUndefined()
  })
})
