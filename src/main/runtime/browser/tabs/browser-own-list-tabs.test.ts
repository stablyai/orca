import { describe, expect, it } from 'vitest'
import type { BrowserTabInfo } from '#shared/browser/runtime/runtime-browser-contracts'
import type { RuntimeMobileSessionTabsSnapshot } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import { BrowserClientPageQueries } from '../client-pages/browser-client-page-queries'
import { RuntimeBrowserPageRegistry } from '../client-pages/runtime-browser-page-registry'
import { withOwnListTabBarProps } from './browser-own-list-tab-props'
import {
  indexBrowserTabBarEntries,
  mergeBrowserTabListing,
  readBrowserTabBarForList
} from './browser-tab-listing'

const LIST = 'person:list-1'
const TEAMMATE_LIST = 'person:shared-1:bot-1:acct-1'
const HOME = 'folder:shared-1'
const PAGE_ID = 'page-1'
const TAB_ID = 'tab-1'

const rawTab: BrowserTabInfo = {
  browserPageId: PAGE_ID,
  index: 0,
  title: 'Example',
  url: 'https://example.com',
  active: true,
  loadError: null,
  certificateFailure: null,
  worktreeId: LIST,
  profileId: 'default',
  profileLabel: 'Default'
}

const barEntry = {
  browserPageId: PAGE_ID,
  unifiedTabId: TAB_ID,
  browserWorkspaceId: 'bws-1',
  worktreeId: LIST,
  title: 'Example',
  url: 'https://example.com',
  loadError: null,
  certificateFailure: null,
  profileId: 'default',
  color: '#ef4444',
  isPinned: true
}

describe('teammate own-list browser tabs', () => {
  it('reads props only from the addressed list snapshot', () => {
    const snapshot: RuntimeMobileSessionTabsSnapshot = {
      worktree: LIST,
      publicationEpoch: 'epoch-1',
      snapshotVersion: 1,
      activeGroupId: null,
      activeTabId: TAB_ID,
      activeTabType: 'browser',
      tabs: [
        {
          type: 'browser',
          id: TAB_ID,
          browserWorkspaceId: PAGE_ID,
          browserPageId: PAGE_ID,
          placement: {
            kind: 'client',
            browserHostClientId: 'host-1',
            browserHostGeneration: 1,
            pageHostGeneration: 1
          },
          title: 'Example',
          url: 'https://example.com',
          loading: false,
          canGoBack: false,
          canGoForward: false,
          isActive: true,
          color: '#ef4444',
          isPinned: true
        }
      ]
    }
    const snapshots = new Map([[LIST, snapshot]])

    expect(readBrowserTabBarForList(snapshots, LIST)).toEqual([
      expect.objectContaining({
        browserPageId: PAGE_ID,
        unifiedTabId: TAB_ID,
        color: '#ef4444',
        isPinned: true
      })
    ])
    expect(readBrowserTabBarForList(snapshots, 'person:other')).toEqual([])
  })

  it('adds metadata only to page IDs in the own list', () => {
    expect(
      withOwnListTabBarProps(
        [rawTab],
        [
          barEntry,
          {
            ...barEntry,
            browserPageId: 'owner-page',
            unifiedTabId: 'owner-tab'
          }
        ]
      )
    ).toEqual([
      expect.objectContaining({
        browserPageId: PAGE_ID,
        unifiedTabId: TAB_ID,
        color: '#ef4444',
        isPinned: true
      })
    ])
  })

  it('keeps tab identity and props when duplicate page rows include an inventory-only entry', () => {
    const inventoryOnly = {
      browserPageId: PAGE_ID,
      worktreeId: LIST,
      title: 'Example',
      url: 'https://example.com',
      loadError: null,
      certificateFailure: null,
      profileId: 'default'
    }
    const tabBar = [
      { ...inventoryOnly, unifiedTabId: TAB_ID, color: '#ef4444', isPinned: true },
      inventoryOnly
    ]

    expect(indexBrowserTabBarEntries(tabBar).get(PAGE_ID)).toMatchObject({
      unifiedTabId: TAB_ID,
      color: '#ef4444',
      isPinned: true
    })
    expect(
      mergeBrowserTabListing({
        tabBar,
        liveTabs: [],
        clientTabs: [rawTab],
        routedPageId: null
      })
    ).toEqual([
      expect.objectContaining({
        browserPageId: PAGE_ID,
        unifiedTabId: TAB_ID,
        color: '#ef4444',
        isPinned: true
      })
    ])
  })

  it('shows teammate props when tabShow names their page through the Home worktree', async () => {
    const registry = new RuntimeBrowserPageRegistry()
    registry.publishClientPage({
      browserPageId: PAGE_ID,
      workspaceId: TEAMMATE_LIST,
      browserProfileId: 'default',
      executionHostKey: 'local',
      placement: {
        kind: 'client',
        browserHostClientId: 'host-1',
        browserHostGeneration: 1,
        pageHostGeneration: 1
      },
      url: 'https://example.com',
      title: 'Example',
      loading: false,
      active: true
    })
    const queries = new BrowserClientPageQueries(
      {
        getAgentBrowserBridge: () => null,
        resolveBrowserWorkspace: async () => ({ id: HOME }),
        getRuntimeBrowserPageRegistry: () => registry,
        notifyBrowserPageList: () => {},
        readBrowserTabBar: () => [],
        readBrowserTabBarForList: (list) =>
          list === TEAMMATE_LIST ? [{ ...barEntry, worktreeId: TEAMMATE_LIST }] : []
      },
      () => ({ id: 'default', label: 'Default' }),
      null
    )

    expect(await queries.browserTabShow({ page: PAGE_ID, worktree: HOME })).toEqual({
      tab: expect.objectContaining({
        browserPageId: PAGE_ID,
        unifiedTabId: TAB_ID,
        color: '#ef4444',
        isPinned: true
      })
    })
  })
})
