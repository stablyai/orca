import { describe, expect, it, vi } from 'vitest'
import type { RuntimeMobileSessionTabsSnapshot } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { BrowserClientPageQueries } from '../client-pages/browser-client-page-queries'
import { RuntimeBrowserPageRegistry } from '../client-pages/runtime-browser-page-registry'
import { findListedBrowserTab } from './browser-tab-annotations'
import { resolveBrowserPageAlias, resolveBrowserPageReference } from './browser-page-alias'
import {
  mergeBrowserTabListing,
  readBrowserTabBar,
  resolveBrowserPageIdFromTabBar
} from './browser-tab-listing'

const entry = {
  browserPageId: 'page-1',
  unifiedTabId: 'tab-1',
  browserWorkspaceId: 'bws-1',
  worktreeId: 'repo::/w',
  title: 'Google',
  url: 'https://www.google.com/',
  loadError: null,
  certificateFailure: null
}

describe('browser tab listing unifiedTabId and alias resolution', () => {
  it('reads unifiedTabId and browserWorkspaceId from session snapshots', () => {
    const snapshot: RuntimeMobileSessionTabsSnapshot = {
      worktree: 'repo::/w',
      publicationEpoch: 'epoch-1',
      snapshotVersion: 1,
      activeGroupId: null,
      activeTabId: 'tab-1',
      activeTabType: 'browser',
      tabs: [
        {
          type: 'browser',
          id: 'tab-1',
          title: 'Google',
          browserWorkspaceId: 'bws-1',
          browserPageId: 'page-1',
          url: 'https://www.google.com/',
          loading: false,
          canGoBack: false,
          canGoForward: false,
          isActive: true
        }
      ]
    }
    const entries = readBrowserTabBar(new Map([['repo::/w', snapshot]]), undefined, () => true)
    expect(entries).toEqual([
      expect.objectContaining({
        browserPageId: 'page-1',
        unifiedTabId: 'tab-1',
        browserWorkspaceId: 'bws-1'
      })
    ])
  })

  it('preserves unifiedTabId on saved, live, and client-hosted rows', () => {
    const [saved] = mergeBrowserTabListing({ tabBar: [entry], liveTabs: [], clientTabs: [] })
    expect(saved).toMatchObject({ browserPageId: 'page-1', unifiedTabId: 'tab-1', loaded: false })

    const live = {
      browserPageId: 'page-1',
      index: 0,
      url: entry.url,
      title: 'Google',
      active: true
    }
    const [mergedLive] = mergeBrowserTabListing({
      tabBar: [entry],
      liveTabs: [live],
      clientTabs: []
    })
    expect(mergedLive).toMatchObject({
      browserPageId: 'page-1',
      unifiedTabId: 'tab-1',
      loaded: true
    })

    const clientTabs = mergeBrowserTabListing({
      tabBar: [entry],
      liveTabs: [],
      clientTabs: [live]
    })
    expect(clientTabs).toHaveLength(1)
    expect(clientTabs[0]).toMatchObject({
      browserPageId: 'page-1',
      unifiedTabId: 'tab-1',
      loaded: true
    })
    expect(findListedBrowserTab(clientTabs, 'tab-1').browserPageId).toBe('page-1')
  })

  it('maps unifiedTabId and browserWorkspaceId while preferring direct page ids', () => {
    const entries = [
      entry,
      { ...entry, browserPageId: 'tab-1', unifiedTabId: 'tab-2', browserWorkspaceId: 'bws-2' }
    ]
    expect(resolveBrowserPageIdFromTabBar([entry], 'tab-1')).toBe('page-1')
    expect(resolveBrowserPageIdFromTabBar([entry], 'bws-1')).toBe('page-1')
    expect(resolveBrowserPageIdFromTabBar([entry], 'unknown')).toBe('unknown')
    // Direct browserPageId match takes precedence over another tab's unifiedTabId.
    expect(resolveBrowserPageIdFromTabBar(entries, 'tab-1')).toBe('tab-1')
  })

  it('resolves aliases scoped to the requested worktree without leaking other worktrees', async () => {
    const host = {
      getAgentBrowserBridge: () => null,
      resolveWorkspaceSelector: async (selector: string) => ({ id: selector }),
      readBrowserTabBar: (worktreeId?: string) => (worktreeId === 'repo::/other' ? [] : [entry])
    }
    expect(resolveBrowserPageAlias(host, 'tab-1', 'repo::/w')).toBe('page-1')
    await expect(resolveBrowserPageReference(host, 'tab-1', 'repo::/w')).resolves.toBe('page-1')
    await expect(resolveBrowserPageReference(host, 'tab-1', 'repo::/other')).resolves.toBe('tab-1')
  })

  it('resolves unifiedTabId in BrowserClientPageQueries tabShow and tabSwitch', async () => {
    const pages = new RuntimeBrowserPageRegistry()
    const switchTo = vi.fn(async ({ page }: { page: string }) => ({
      switched: 0,
      browserPageId: page
    }))
    const queries = new BrowserClientPageQueries(
      {
        getAgentBrowserBridge: () => null,
        resolveBrowserWorkspace: async (selector) => ({ id: selector }),
        getRuntimeBrowserPageRegistry: () => pages,
        notifyBrowserPageList: () => {}
      },
      () => ({ id: 'default', label: 'Default' }),
      {
        list: async () => ({
          tabs: [
            {
              browserPageId: 'page-1',
              unifiedTabId: 'tab-1',
              index: 0,
              url: 'https://www.google.com/',
              title: 'Google',
              active: true,
              worktreeId: 'repo::/w'
            }
          ]
        }),
        current: async () => {
          throw new Error('unused')
        },
        switchTo
      }
    )

    await expect(queries.browserTabShow({ page: 'tab-1' })).resolves.toMatchObject({
      tab: { browserPageId: 'page-1', unifiedTabId: 'tab-1' }
    })
    await expect(queries.browserTabSwitch({ page: 'tab-1' })).resolves.toEqual({
      switched: 0,
      browserPageId: 'page-1'
    })
    expect(switchTo).toHaveBeenCalledWith({ page: 'page-1' })
  })
})
