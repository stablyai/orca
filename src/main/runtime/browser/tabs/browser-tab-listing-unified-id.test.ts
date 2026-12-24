import { describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import type { RuntimeMobileSessionTabsSnapshot } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { partialRuntimeStore } from '../../construction/test-context/runtime-store-partial-fixture'
import { OrcaRuntimeService } from '../../orca-runtime'
import { isStreamingMethod, type RpcMethod, type RpcRegistry } from '../../rpc/core'
import { admitRpcRequest } from '../../rpc/dispatch/rpc-request-admission-prologue'
import { BrowserClientPageQueries } from '../client-pages/browser-client-page-queries'
import {
  getRuntimeBrowserPageRegistry,
  RuntimeBrowserPageRegistry
} from '../client-pages/runtime-browser-page-registry'
import { browserPageUnlisted } from '../commands/browser-live-registered-pages'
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

  it('extracts unifiedTabId for placement-backed client tabs without listing them as host tabs', () => {
    const placement = {
      kind: 'client' as const,
      browserHostClientId: 'desk-1',
      browserHostGeneration: 1,
      pageHostGeneration: 1
    }
    const snapshot: RuntimeMobileSessionTabsSnapshot = {
      worktree: 'repo::/w',
      publicationEpoch: 'epoch-1',
      snapshotVersion: 1,
      activeGroupId: null,
      activeTabId: 'tab-client-1',
      activeTabType: 'browser',
      browserPageInventory: [],
      tabs: [
        {
          type: 'browser',
          id: 'tab-client-1',
          title: 'Client Page',
          browserWorkspaceId: 'bws-client-1',
          browserPageId: 'page-client-1',
          placement,
          url: 'https://example.com/',
          loading: false,
          canGoBack: false,
          canGoForward: false,
          isActive: true
        },
        {
          type: 'browser',
          id: 'tab-server-1',
          title: 'Server Page',
          browserWorkspaceId: 'bws-server-1',
          browserPageId: 'page-server-1',
          placement: { kind: 'server' },
          url: 'https://server.example.com/',
          loading: false,
          canGoBack: false,
          canGoForward: false,
          isActive: false
        }
      ]
    }

    const bar = readBrowserTabBar(new Map([['repo::/w', snapshot]]), 'repo::/w', () => true)
    expect(bar).toEqual([
      expect.objectContaining({
        browserPageId: 'page-client-1',
        unifiedTabId: 'tab-client-1',
        browserWorkspaceId: 'bws-client-1',
        clientHosted: true
      })
    ])
    // A client-placed snapshot row is never emitted as a phantom unloaded host tab.
    expect(mergeBrowserTabListing({ tabBar: bar, liveTabs: [], clientTabs: [] })).toEqual([])
    expect(browserPageUnlisted({ readBrowserTabBar: () => bar }, 'repo::/w', 'page-client-1')).toBe(
      true
    )

    const merged = mergeBrowserTabListing({
      tabBar: bar,
      liveTabs: [],
      clientTabs: [
        {
          browserPageId: 'page-client-1',
          index: 0,
          url: 'https://example.com/',
          title: 'Client Page',
          active: true
        }
      ]
    })
    expect(merged).toEqual([
      expect.objectContaining({
        browserPageId: 'page-client-1',
        unifiedTabId: 'tab-client-1',
        loaded: true
      })
    ])
  })

  it('exposes and resolves unifiedTabId for registry-backed Orcad client pages', async () => {
    const placement = {
      kind: 'client' as const,
      browserHostClientId: 'desk-1',
      browserHostGeneration: 1,
      pageHostGeneration: 1
    }
    const snapshot: RuntimeMobileSessionTabsSnapshot = {
      worktree: 'repo::/w',
      publicationEpoch: 'epoch-1',
      snapshotVersion: 1,
      activeGroupId: null,
      activeTabId: 'tab-client-1',
      activeTabType: 'browser',
      tabs: [
        {
          type: 'browser',
          id: 'tab-client-1',
          title: 'Client Page',
          browserWorkspaceId: 'bws-client-1',
          browserPageId: 'page-client-1',
          placement,
          url: 'https://example.com/',
          loading: false,
          canGoBack: false,
          canGoForward: false,
          isActive: true
        },
        {
          type: 'browser',
          id: 'tab-server-1',
          title: 'Server Page',
          browserWorkspaceId: 'bws-server-1',
          browserPageId: 'page-server-1',
          placement: { kind: 'server' },
          url: 'https://server.example.com/',
          loading: false,
          canGoBack: false,
          canGoForward: false,
          isActive: false
        }
      ]
    }
    const snapshots = new Map([['repo::/w', snapshot]])
    const pages = new RuntimeBrowserPageRegistry()
    pages.publishClientPage({
      browserPageId: 'page-client-1',
      workspaceId: 'repo::/w',
      browserProfileId: 'default',
      executionHostKey: 'local',
      placement,
      url: 'https://example.com/',
      title: 'Client Page',
      loading: false,
      active: true
    })
    const queries = new BrowserClientPageQueries(
      {
        getAgentBrowserBridge: () => null,
        resolveBrowserWorkspace: async (selector) => ({ id: selector.replace(/^id:/, '') }),
        getRuntimeBrowserPageRegistry: () => pages,
        notifyBrowserPageList: () => {},
        readBrowserTabBar: (worktreeId) => readBrowserTabBar(snapshots, worktreeId, () => true)
      },
      () => ({ id: 'default', label: 'Default' }),
      null
    )

    await expect(queries.browserTabList({ worktree: 'id:repo::/w' })).resolves.toMatchObject({
      tabs: [{ browserPageId: 'page-client-1', unifiedTabId: 'tab-client-1' }]
    })
    await expect(queries.browserTabShow({ page: 'tab-client-1' })).resolves.toMatchObject({
      tab: { browserPageId: 'page-client-1', unifiedTabId: 'tab-client-1' }
    })
    await expect(
      queries.browserTabSwitch({ page: 'bws-client-1', worktree: 'id:repo::/w' })
    ).resolves.toEqual({
      switched: 0,
      browserPageId: 'page-client-1'
    })
    for (const page of ['page-client-1', 'tab-client-1', 'bws-client-1']) {
      await expect(
        queries.browserTabShow({ page, worktree: 'id:repo::/other' })
      ).rejects.toMatchObject({
        code: 'browser_unavailable'
      })
    }
  })

  it('refuses a teammate addressing another person’s client page by copied unifiedTabId', async () => {
    const worktreeId = 'folder:shared-1'
    const placement = {
      kind: 'client' as const,
      browserHostClientId: 'owner-host',
      browserHostGeneration: 1,
      pageHostGeneration: 1
    }
    const store = partialRuntimeStore({
      getProjectGroups: () => [],
      getFolderWorkspaces: () => [
        {
          id: 'shared-1',
          projectGroupId: 'grp-1',
          name: 'Shared',
          folderPath: '/shared',
          linkedTask: null,
          comment: '',
          isArchived: false,
          isUnread: false,
          isPinned: false,
          sortOrder: 0,
          lastActivityAt: 0,
          createdAt: 0,
          updatedAt: 0
        }
      ],
      getBots: () => []
    })
    const runtime = new OrcaRuntimeService(store)
    getRuntimeBrowserPageRegistry(runtime).publishClientPage({
      browserPageId: 'page-owner-1',
      workspaceId: worktreeId,
      browserProfileId: 'default',
      executionHostKey: 'local',
      placement,
      pairedDeviceId: 'owner-desk',
      url: 'https://owner.example.com/',
      title: 'Owner Page',
      loading: false,
      active: true
    })
    runtime.mobileSessionTabsByWorktree.set(worktreeId, {
      worktree: worktreeId,
      publicationEpoch: 'epoch-1',
      snapshotVersion: 1,
      activeGroupId: null,
      activeTabId: 'tab-owner-1',
      activeTabType: 'browser',
      tabs: [
        {
          type: 'browser',
          id: 'tab-owner-1',
          title: 'Owner Page',
          browserWorkspaceId: 'bws-owner-1',
          browserPageId: 'page-owner-1',
          placement,
          url: 'https://owner.example.com/',
          loading: false,
          canGoBack: false,
          canGoForward: false,
          isActive: true
        }
      ]
    })
    const method: RpcMethod = {
      name: 'browser.tabClose',
      permission: 'workspace',
      share: 'not-shared',
      params: z.looseObject({ page: z.string(), worktree: z.string() }),
      handler: async () => ({ closed: true })
    }
    const registry: RpcRegistry = new Map([[method.name, method]])
    const result = await admitRpcRequest(
      {
        runtime,
        registry,
        meta: { runtimeId: 'rt-1' }
      },
      {
        id: 'req-1',
        authToken: '',
        method: 'browser.tabClose',
        params: { page: 'tab-owner-1', worktree: `id:${worktreeId}` }
      },
      {
        pairedDeviceId: 'mate-desk',
        callerScope: {
          kind: 'bot-share',
          botId: 'bot-1',
          accountId: 'usr_mate',
          workspaceTier: true
        }
      },
      (candidate): candidate is RpcMethod => !isStreamingMethod(candidate)
    )
    expect(result).toMatchObject({
      rejected: { ok: false, error: { code: 'forbidden' } }
    })
  })
})
