import { describe, expect, it, vi } from 'vitest'
import { BROWSER_CLIENT_AUTOMATION_HOST_CAPABILITY } from '../../../../shared/browser/client-hosting/browser-client-automation-protocol'
import { BROWSER_CLIENT_POPUP_PAGES_HOST_CAPABILITY } from '../../../../shared/browser/client-hosting/browser-client-popup-protocol'
import type { BrowserClientHostCommandEvent } from '../../../../shared/browser/client-hosting/browser-client-host-protocol'
import { getBrowserHostLeaseRegistry } from '../../browser-host/leases/browser-host-lease-registry-instance'
import type { RpcCallerIdentity } from '../../rpc/callers/rpc-caller-identity'
import { routeRuntimeBrowserClientAutomation } from '../client-pages/runtime-browser-client-automation'
import { getRuntimeBrowserPageRegistry } from '../client-pages/runtime-browser-page-registry'
import { RuntimeBrowserTabCatalog } from './browser-tab-catalog'
import { RuntimeBrowserTabQueries } from './browser-tab-queries'

const LOCAL_CLI_CALLER: RpcCallerIdentity = { kind: 'local-cli' }

function setupMultiWorktreePopups() {
  const runtime = {
    getRuntimeId: () => 'runtime-linux',
    notifyBrowserPageList: vi.fn(),
    markClientHostedPagesReconciled: vi.fn(),
    registerSubscriptionCleanup: vi.fn()
  }
  const leases = getBrowserHostLeaseRegistry(runtime)
  const pages = getRuntimeBrowserPageRegistry(runtime)
  const delivered: BrowserClientHostCommandEvent[] = []
  const handle = leases.attach({
    browserHostClientId: 'desktop-1',
    connectionId: 'conn-1',
    pairedDeviceId: 'device-1',
    hostCapabilities: [
      'webview',
      BROWSER_CLIENT_AUTOMATION_HOST_CAPABILITY,
      BROWSER_CLIENT_POPUP_PAGES_HOST_CAPABILITY
    ],
    pageCommandProtocolVersion: 1,
    pageInventoryProtocolVersion: 1,
    pageInventory: [],
    pageReconciliationProtocolVersion: 1,
    leaseReconnectProtocolVersion: 1
  })
  leases.attachCommandDelivery(
    {
      authorityEpoch: handle.lease.authorityEpoch,
      browserHostClientId: handle.lease.browserHostClientId,
      browserHostGeneration: handle.lease.browserHostGeneration,
      pairedDeviceId: 'device-1'
    },
    (event) => delivered.push(event)
  )
  leases.grantExecutionHost(
    {
      authorityEpoch: handle.lease.authorityEpoch,
      browserHostClientId: handle.lease.browserHostClientId,
      browserHostGeneration: handle.lease.browserHostGeneration,
      pairedDeviceId: 'device-1'
    },
    'exec-1'
  )
  const settle = (event: BrowserClientHostCommandEvent, value?: unknown) => {
    const { type: _type, command: _command, ...params } = event
    leases.settleClientPageCommand(
      {
        authorityEpoch: event.authorityEpoch,
        browserHostClientId: event.browserHostClientId,
        browserHostGeneration: event.browserHostGeneration,
        connectionId: 'conn-1',
        pairedDeviceId: 'device-1'
      },
      { ...params, result: { status: 'completed', ...(value !== undefined ? { value } : {}) } }
    )
  }
  const placementA = leases.placeClientPage('tab-a', 'desktop-1')
  const placementB = leases.placeClientPage('tab-b', 'desktop-1')
  if (placementA.kind !== 'client' || placementB.kind !== 'client') {
    throw new Error('expected client placements')
  }
  for (const [pageId, placement, workspaceId] of [
    ['tab-a', placementA, 'repo::/worktree-a'],
    ['tab-b', placementB, 'repo::/worktree-b']
  ] as const) {
    const created = leases.issueClientPageCommand(
      {
        authorityRuntimeId: leases.authorityRuntimeId,
        authorityEpoch: leases.authorityEpoch,
        browserPageId: pageId,
        browserHostClientId: placement.browserHostClientId,
        browserHostGeneration: placement.browserHostGeneration,
        pageHostGeneration: placement.pageHostGeneration
      },
      {
        type: 'createPage',
        browserProfileId: 'default',
        executionHostKey: 'exec-1',
        workspaceId
      }
    )
    settle(created.event)
    pages.publishClientPage({
      browserPageId: pageId,
      workspaceId,
      browserProfileId: 'default',
      executionHostKey: 'exec-1',
      placement,
      pairedDeviceId: 'device-1',
      url: `http://127.0.0.1:8000/${pageId}`,
      title: pageId,
      loading: false,
      active: pageId === 'tab-a'
    })
  }
  delivered.length = 0
  pages.popups.upsert('tab-a', placementA, {
    browserPageId: 'popup-42',
    url: 'http://127.0.0.1:8000/popup.html',
    title: 'Popup A',
    loading: false,
    revision: 1
  })
  return { leases, pages, delivered, settle }
}

describe('client-hosted popup workspace scope and tab query indexing', () => {
  it('rejects cross-worktree popup automation and preserves caller list scope in browserTabShow', async () => {
    const { leases, pages, delivered, settle } = setupMultiWorktreePopups()
    const resolveWorkspace = async (selector: string) => ({
      id: selector.startsWith('id:') ? selector.slice(3) : selector
    })

    // Cross-worktree popup automation is refused without dispatching any command to desktop.
    await expect(
      routeRuntimeBrowserClientAutomation({
        method: 'browser.snapshot',
        params: { page: 'popup-42', worktree: 'id:repo::/worktree-b' },
        caller: LOCAL_CLI_CALLER,
        pages,
        leases,
        hasLocalBrowser: () => false,
        canPlacePairedPage: () => true,
        resolveWorkspace
      })
    ).rejects.toMatchObject({ code: 'browser_tab_not_found' })
    expect(delivered).toHaveLength(0)

    // Matching worktree and unscoped requests both route to desktop cleanly.
    const matchingRoute = routeRuntimeBrowserClientAutomation({
      method: 'browser.snapshot',
      params: { page: 'popup-42', worktree: 'id:repo::/worktree-a' },
      caller: LOCAL_CLI_CALLER,
      pages,
      leases,
      hasLocalBrowser: () => false,
      canPlacePairedPage: () => true,
      resolveWorkspace
    })
    await vi.waitFor(() => expect(delivered).toHaveLength(1))
    settle(delivered[0], { ok: true })
    await expect(matchingRoute).resolves.toEqual({ handled: true, result: { ok: true } })

    // RuntimeBrowserTabQueries.browserTabShow preserves unscoped vs scoped indices.
    const queryHost = {
      getAgentBrowserBridge: () => null,
      resolveBrowserWorkspace: resolveWorkspace,
      getRuntimeBrowserPageRegistry: () => pages,
      markHeadlessBrowserSessionTabActive: vi.fn(),
      notifyHeadlessBrowserSessionTabsChanged: vi.fn(),
      notifyBrowserPageList: vi.fn(),
      readBrowserPageAnnotations: () => [],
      readBrowserTabBar: () => []
    }
    const stubTargets = {
      requireAgentBrowserBridge: () => {
        throw new Error('bridge unused')
      },
      resolveBrowserCommandTarget: async () => {
        throw new Error('unused')
      },
      resolveBrowserWorktreeId: async () => undefined,
      notifyRendererBrowserPaneFocus: vi.fn(),
      ensureBrowserPageActive: async () => {}
    }
    const catalog = new RuntimeBrowserTabCatalog(queryHost, stubTargets)
    const queries = new RuntimeBrowserTabQueries(queryHost, stubTargets, catalog)

    // Unscoped list order is [tab-a (0), tab-b (1), popup-42 (2)].
    const unscopedList = await queries.browserTabList({})
    expect(unscopedList.tabs.map((tab) => [tab.browserPageId, tab.index])).toEqual([
      ['tab-a', 0],
      ['tab-b', 1],
      ['popup-42', 2]
    ])
    const unscopedShow = await queries.browserTabShow({ page: 'popup-42' })
    expect(unscopedShow.tab.index).toBe(2)

    // Scoped list order for repo::/worktree-a is [tab-a (0), popup-42 (1)].
    const scopedShow = await queries.browserTabShow({
      page: 'popup-42',
      worktree: 'id:repo::/worktree-a'
    })
    expect(scopedShow.tab.index).toBe(1)
  })
})
