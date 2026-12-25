import { describe, expect, it, vi } from 'vitest'
import { BROWSER_CLIENT_AUTOMATION_HOST_CAPABILITY } from '../../../../shared/browser/client-hosting/browser-client-automation-protocol'
import type { BrowserClientHostCommandEvent } from '../../../../shared/browser/client-hosting/browser-client-host-protocol'
import { BROWSER_CLIENT_POPUP_PAGES_HOST_CAPABILITY } from '../../../../shared/browser/client-hosting/browser-client-popup-protocol'
import {
  BROWSER_CLIENT_HOST_RUNTIME_CAPABILITY,
  BROWSER_CLIENT_POPUP_STATE_RUNTIME_CAPABILITY
} from '../../../../shared/browser/runtime/browser-runtime-capabilities'
import type { BrowserHostLeaseRegistry } from '../../browser-host/leases/browser-host-lease-registry'
import { getBrowserHostLeaseRegistry } from '../../browser-host/leases/browser-host-lease-registry-instance'
import { BROWSER_CLIENT_HOST_POPUP_STATE_METHOD } from '../../rpc/methods/browser/browser-client-host-popup-state'
import { RuntimeBrowserTabCatalog } from '../tabs/browser-tab-catalog'
import { RuntimeBrowserTabQueries } from '../tabs/browser-tab-queries'
import { createBrowserClientPage } from './browser-client-page-opening'
import { closeRuntimeBrowserClientPopup } from './browser-client-page-close'
import { routeRuntimeBrowserClientAutomation } from './runtime-browser-client-automation'
import {
  getRuntimeBrowserPageRegistry,
  RuntimeBrowserPageRegistry
} from './runtime-browser-page-registry'

const CLIENT_PLACEMENT = {
  kind: 'client' as const,
  browserHostClientId: 'desktop-1',
  browserHostGeneration: 1,
  pageHostGeneration: 1
}

function settleCommand(
  leases: BrowserHostLeaseRegistry,
  event: BrowserClientHostCommandEvent,
  result:
    | { status: 'completed'; value?: unknown }
    | { status: 'failed'; errorCode: string; errorMessage?: string }
) {
  const { type: _type, command: _command, ...params } = event
  leases.settleClientPageCommand(
    {
      authorityEpoch: event.authorityEpoch,
      browserHostClientId: event.browserHostClientId,
      browserHostGeneration: event.browserHostGeneration,
      connectionId: 'conn-1',
      pairedDeviceId: 'device-1'
    },
    { ...params, result }
  )
}

function setupHostedOpener(maxPages?: number) {
  const runtime = {
    getRuntimeId: () => 'runtime-test',
    notifyBrowserPageList: vi.fn()
  }
  const leases = getBrowserHostLeaseRegistry(runtime)
  const pages = maxPages
    ? new RuntimeBrowserPageRegistry({ maxPages })
    : getRuntimeBrowserPageRegistry(runtime)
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
  const delivered: BrowserClientHostCommandEvent[] = []
  leases.attachCommandDelivery(
    {
      authorityEpoch: handle.lease.authorityEpoch,
      browserHostClientId: handle.lease.browserHostClientId,
      browserHostGeneration: handle.lease.browserHostGeneration,
      pairedDeviceId: 'device-1'
    },
    (event) => delivered.push(event)
  )
  const placement = leases.placeClientPage('tab-1', 'desktop-1')
  if (placement.kind !== 'client') {
    throw new Error('expected client placement')
  }
  leases.grantExecutionHost(
    {
      authorityEpoch: handle.lease.authorityEpoch,
      browserHostClientId: handle.lease.browserHostClientId,
      browserHostGeneration: handle.lease.browserHostGeneration,
      pairedDeviceId: 'device-1'
    },
    'exec-1'
  )
  const created = leases.issueClientPageCommand(
    {
      authorityRuntimeId: leases.authorityRuntimeId,
      authorityEpoch: leases.authorityEpoch,
      browserPageId: 'tab-1',
      browserHostClientId: placement.browserHostClientId,
      browserHostGeneration: placement.browserHostGeneration,
      pageHostGeneration: placement.pageHostGeneration
    },
    {
      type: 'createPage',
      browserProfileId: 'default',
      executionHostKey: 'exec-1',
      workspaceId: 'repo::/worktree'
    }
  )
  settleCommand(leases, created.event, { status: 'completed' })
  delivered.length = 0
  pages.publishClientPage({
    browserPageId: 'tab-1',
    workspaceId: 'repo::/worktree',
    browserProfileId: 'default',
    executionHostKey: 'exec-1',
    placement,
    pairedDeviceId: 'device-1',
    url: 'http://127.0.0.1:8000/',
    title: 'Opener',
    loading: false,
    active: true
  })
  return { runtime, leases, pages, placement, delivered }
}

describe('client-hosted popup collision guards, mixed-runtime disambiguation, and close reliability', () => {
  it('rejects publishClientPage and createBrowserClientPage pageId collisions with an existing popup before capacity checks without deleting it', async () => {
    const pages = new RuntimeBrowserPageRegistry({ maxPages: 1 })
    pages.publishClientPage({
      browserPageId: 'tab-1',
      workspaceId: 'repo::/worktree-a',
      browserProfileId: 'default',
      executionHostKey: 'exec-1',
      placement: CLIENT_PLACEMENT,
      url: 'http://127.0.0.1:8000/a',
      title: 'Opener A',
      loading: false,
      active: true
    })
    expect(
      pages.popups.upsert('tab-1', CLIENT_PLACEMENT, {
        browserPageId: 'popup-42',
        url: 'http://127.0.0.1:8000/popup.html',
        title: 'Popup A',
        loading: false,
        revision: 1
      })
    ).toBe(true)

    // Registry is at maxPages = 1; collision check must reject BEFORE capacity check and leave popup-42 intact.
    expect(() =>
      pages.publishClientPage({
        browserPageId: 'popup-42',
        workspaceId: 'repo::/worktree-b',
        browserProfileId: 'default',
        executionHostKey: 'exec-2',
        placement: { ...CLIENT_PLACEMENT, browserHostClientId: 'desktop-2' },
        url: 'http://127.0.0.1:8000/hijack',
        title: 'Hijack',
        loading: false,
        active: false
      })
    ).toThrow('browser_page_replacement_requires_retirement')
    expect(pages.popups.get('popup-42')).toMatchObject({
      browserPageId: 'popup-42',
      openerBrowserPageId: 'tab-1',
      title: 'Popup A'
    })

    // createBrowserClientPage also rejects colliding caller-supplied page before touching leases or serveBrowserTabs.
    const openThenStart = vi.fn()
    await expect(
      createBrowserClientPage(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only registry and serveBrowserTabs are touched before rejection.
        {
          getRuntimeBrowserPageRegistry: () => pages,
          serveBrowserTabs: { openThenStart }
        } as unknown as Parameters<typeof createBrowserClientPage>[0],
        {
          page: 'popup-42',
          url: 'http://127.0.0.1:8000/hijack',
          placement: { kind: 'client', browserHostClientId: 'desktop-2' }
        },
        {
          worktree: { id: 'repo::/worktree-b' },
          browserProfileId: 'default',
          caller: { pairedDeviceId: 'device-2' }
        }
      )
    ).rejects.toThrow('browser_page_replacement_requires_retirement')
    expect(openThenStart).not.toHaveBeenCalled()
    expect(pages.popups.get('popup-42')).toMatchObject({ openerBrowserPageId: 'tab-1' })
  })

  it('disambiguates paired-desktop popups on a mixed runtime so local popups are never shadowed', async () => {
    const { leases, pages, placement, delivered } = setupHostedOpener()
    const localPopups = new Set(['popup-42'])
    pages.setLocalPopupConflictDetector({
      hasLocalEngine: () => true,
      hasLocalPopupId: (id) => localPopups.has(id)
    })

    expect(
      pages.popups.upsert('tab-1', placement, {
        browserPageId: 'popup-42',
        url: 'http://127.0.0.1:8000/paired-popup.html',
        title: 'Paired Popup',
        loading: false,
        revision: 1
      })
    ).toBe(true)

    const [pairedPopup] = pages.popups.forPages([{ browserPageId: 'tab-1' }])
    expect(pairedPopup.browserPageId).not.toBe('popup-42')
    expect(pairedPopup.browserPageId).toMatch(/^popup-\d+$/)
    expect(pairedPopup.remotePopupPageId).toBe('popup-42')

    const localTab = {
      browserPageId: 'local-tab',
      index: 0,
      url: 'http://127.0.0.1:8000/local',
      title: 'Local Opener',
      active: false,
      loadError: null,
      certificateFailure: null
    }
    const localPopupTab = {
      browserPageId: 'popup-42',
      index: 1,
      url: 'http://127.0.0.1:8000/local-popup',
      title: 'Local Popup',
      active: false,
      loadError: null,
      certificateFailure: null,
      openerBrowserPageId: 'local-tab'
    }
    const bridge = {
      tabList: () => ({ tabs: [localTab, localPopupTab] }),
      getRoutedPageId: () => 'local-tab'
    }
    type CatalogBridge = NonNullable<
      ReturnType<ConstructorParameters<typeof RuntimeBrowserTabCatalog>[0]['getAgentBrowserBridge']>
    >
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tab catalog only reads tabList and getRoutedPageId from bridge.
    const typedBridge = bridge as unknown as CatalogBridge
    const host = {
      getAgentBrowserBridge: () => typedBridge,
      resolveBrowserWorkspace: async () => ({ id: 'repo::/worktree' }),
      getRuntimeBrowserPageRegistry: () => pages,
      markHeadlessBrowserSessionTabActive: vi.fn(),
      notifyHeadlessBrowserSessionTabsChanged: vi.fn(),
      notifyBrowserPageList: vi.fn(),
      readBrowserTabBar: () => [],
      readBrowserPageAnnotations: vi.fn()
    }
    const catalog = new RuntimeBrowserTabCatalog(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: host implements the RuntimeBrowserTabCatalog subset.
      host as unknown as ConstructorParameters<typeof RuntimeBrowserTabCatalog>[0],
      {
        requireAgentBrowserBridge: () => typedBridge
      }
    )
    const queries = new RuntimeBrowserTabQueries(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: host implements the RuntimeBrowserTabQueries subset.
      host as unknown as ConstructorParameters<typeof RuntimeBrowserTabQueries>[0],
      {
        requireAgentBrowserBridge: () => typedBridge,
        resolveBrowserCommandTarget: async ({ page, worktree }) => ({
          browserPageId: page,
          worktreeId: worktree ? 'repo::/worktree' : undefined
        }),
        resolveBrowserWorktreeId: async () => 'repo::/worktree',
        notifyRendererBrowserPaneFocus: vi.fn(),
        ensureBrowserPageActive: vi.fn()
      },
      catalog
    )

    // Both local popup-42 and paired popup appear in tab list without shadowing.
    const listed = await queries.browserTabList({ worktree: 'id:repo::/worktree' })
    expect(listed.tabs.map((tab) => tab.browserPageId)).toEqual([
      'local-tab',
      'popup-42',
      'tab-1',
      pairedPopup.browserPageId
    ])

    // Automation targeting local popup-42 falls through to the local bridge; paired id routes to desktop.
    const localRoute = await routeRuntimeBrowserClientAutomation({
      method: 'browser.snapshot',
      params: { page: 'popup-42' },
      caller: { kind: 'local-cli' },
      pages,
      leases,
      hasLocalBrowser: () => true,
      canPlacePairedPage: () => true,
      resolveWorkspace: async () => ({ id: 'repo::/worktree' })
    })
    expect(localRoute).toEqual({ handled: false })

    const pairedRoute = routeRuntimeBrowserClientAutomation({
      method: 'browser.snapshot',
      params: { page: pairedPopup.browserPageId },
      caller: { kind: 'local-cli' },
      pages,
      leases,
      hasLocalBrowser: () => true,
      canPlacePairedPage: () => true,
      resolveWorkspace: async () => ({ id: 'repo::/worktree' })
    })
    await vi.waitFor(() => expect(delivered).toHaveLength(1))
    expect(delivered[0].command).toMatchObject({
      type: 'automation',
      popupPageId: 'popup-42',
      params: { page: 'popup-42' }
    })
    settleCommand(leases, delivered[0], {
      status: 'completed',
      value: { browserPageId: 'popup-42', ok: true }
    })
    await expect(pairedRoute).resolves.toEqual({
      handled: true,
      result: { browserPageId: pairedPopup.browserPageId, ok: true }
    })
  })

  it('returns structured stale and absent outcomes from browser.clientHost.popupState and refuses close when placement is unavailable', async () => {
    const { runtime, leases, pages, placement } = setupHostedOpener()
    const rpcContext = {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: popupState handler only indexes registries by runtime identity.
      runtime: runtime as never,
      pairedDeviceId: 'device-1',
      connectionId: 'conn-1',
      clientKind: 'runtime' as const,
      clientCapabilities: [
        BROWSER_CLIENT_HOST_RUNTIME_CAPABILITY,
        BROWSER_CLIENT_POPUP_STATE_RUNTIME_CAPABILITY
      ]
    }
    const callPopupState = (params: Record<string, unknown>) =>
      BROWSER_CLIENT_HOST_POPUP_STATE_METHOD.handler(
        BROWSER_CLIENT_HOST_POPUP_STATE_METHOD.params.parse(params),
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test passes minimal RpcMethodContext fields read by handler.
        rpcContext as never
      )

    expect(
      callPopupState({
        browserHostClientId: placement.browserHostClientId,
        browserHostGeneration: placement.browserHostGeneration,
        browserPageId: 'popup-70',
        openerBrowserPageId: 'tab-1',
        openerPageHostGeneration: placement.pageHostGeneration,
        revision: 4,
        state: 'open',
        url: 'http://127.0.0.1:8000/popup.html',
        title: 'Popup 70',
        loading: false
      })
    ).toEqual({ accepted: true })

    // Stale close revision reports reason: 'stale' and storedRevision: 4.
    expect(
      callPopupState({
        browserHostClientId: placement.browserHostClientId,
        browserHostGeneration: placement.browserHostGeneration,
        browserPageId: 'popup-70',
        openerBrowserPageId: 'tab-1',
        openerPageHostGeneration: placement.pageHostGeneration,
        revision: 3,
        state: 'closed',
        url: 'http://127.0.0.1:8000/popup.html',
        title: 'Popup 70',
        loading: false
      })
    ).toEqual({ accepted: false, reason: 'stale', storedRevision: 4 })

    // Closing an already absent popup reports reason: 'absent'.
    expect(
      callPopupState({
        browserHostClientId: placement.browserHostClientId,
        browserHostGeneration: placement.browserHostGeneration,
        browserPageId: 'popup-99',
        openerBrowserPageId: 'tab-1',
        openerPageHostGeneration: placement.pageHostGeneration,
        revision: 2,
        state: 'closed',
        url: 'about:blank',
        title: '',
        loading: false
      })
    ).toEqual({ accepted: false, reason: 'absent' })

    // If host placement disappears, closeRuntimeBrowserClientPopup refuses instead of falsely returning { closed: true }.
    const popup = pages.popups.get('popup-70')!
    const retirement = leases.beginPageRetirement('tab-1', placement)
    leases.completePageRetirement(retirement)
    await expect(
      closeRuntimeBrowserClientPopup(
        { getRuntimeBrowserPageRegistry: () => pages, getBrowserHostLeaseRegistry: () => leases },
        popup
      )
    ).rejects.toMatchObject({ code: 'browser_error' })
    expect(pages.popups.get('popup-70')).toBeDefined()
  })

  it('keeps popup registered on cancelled close until desktop confirms closure', async () => {
    const { leases, pages, placement, delivered } = setupHostedOpener()
    pages.popups.upsert('tab-1', placement, {
      browserPageId: 'popup-71',
      url: 'http://127.0.0.1:8000/beforeunload.html',
      title: 'Beforeunload Popup',
      loading: false,
      revision: 1
    })
    const popup = pages.popups.get('popup-71')!

    // Desktop reports browser_error (close cancelled/timed out while still alive) -> popup remains registered.
    const cancelledClose = closeRuntimeBrowserClientPopup(
      { getRuntimeBrowserPageRegistry: () => pages, getBrowserHostLeaseRegistry: () => leases },
      popup
    )
    await vi.waitFor(() => expect(delivered).toHaveLength(1))
    settleCommand(leases, delivered[0], {
      status: 'failed',
      errorCode: 'browser_error',
      errorMessage: 'Failed to close browser popup popup-71'
    })
    await expect(cancelledClose).rejects.toMatchObject({ code: 'browser_error' })
    expect(pages.popups.get('popup-71')).toMatchObject({ browserPageId: 'popup-71' })

    // Once desktop confirms closure, runtime removes the popup and returns { closed: true }.
    const confirmedClose = closeRuntimeBrowserClientPopup(
      { getRuntimeBrowserPageRegistry: () => pages, getBrowserHostLeaseRegistry: () => leases },
      popup
    )
    await vi.waitFor(() => expect(delivered).toHaveLength(2))
    settleCommand(leases, delivered[1], { status: 'completed', value: { closed: true } })
    await expect(confirmedClose).resolves.toEqual({ closed: true })
    expect(pages.popups.get('popup-71')).toBeUndefined()
  })

  it('keeps updating and reconciling a disambiguated popup when a top-level page shares its desktop-local id', () => {
    const { pages, placement } = setupHostedOpener()
    pages.setLocalPopupConflictDetector({
      hasLocalEngine: () => true,
      hasLocalPopupId: () => false
    })

    // Mixed runtime allocates a distinct public selector for desktop-local popup-42.
    expect(
      pages.popups.upsert('tab-1', placement, {
        browserPageId: 'popup-42',
        url: 'http://127.0.0.1:8000/initial.html',
        title: 'Initial',
        loading: true,
        revision: 1
      })
    ).toBe(true)
    const [initialPopup] = pages.popups.forPages([{ browserPageId: 'tab-1' }])
    expect(initialPopup.browserPageId).not.toBe('popup-42')
    expect(initialPopup.remotePopupPageId).toBe('popup-42')

    // A top-level page later takes browserPageId 'popup-42' (no public selector conflict).
    pages.publishClientPage({
      browserPageId: 'popup-42',
      workspaceId: 'repo::/worktree',
      browserProfileId: 'default',
      executionHostKey: 'exec-1',
      placement: { ...placement, pageHostGeneration: 9 },
      pairedDeviceId: 'device-1',
      url: 'https://top-level.example',
      title: 'Top-Level Page',
      loading: false,
      active: false
    })

    // Live metadata updates for desktop-local popup-42 still apply to the disambiguated public id.
    expect(
      pages.popups.upsert('tab-1', placement, {
        browserPageId: 'popup-42',
        url: 'http://127.0.0.1:8000/post-done.html',
        title: 'Updated After Top-Level',
        loading: false,
        revision: 2
      })
    ).toBe(true)
    expect(pages.popups.get(initialPopup.browserPageId)).toMatchObject({
      browserPageId: initialPopup.browserPageId,
      remotePopupPageId: 'popup-42',
      url: 'http://127.0.0.1:8000/post-done.html',
      title: 'Updated After Top-Level',
      metadataRevision: 2
    })
    expect(pages.getPage('popup-42')).toMatchObject({ title: 'Top-Level Page' })

    // Reconnect reconciliation (adoption + finish) retains the disambiguated popup without dropping it.
    const nextPlacement = { ...placement, pageHostGeneration: 5 }
    pages.replaceClientPagePlacement('tab-1', placement, nextPlacement)
    const sync = pages.popups.beginAttachSync(
      nextPlacement.browserHostClientId,
      nextPlacement.browserHostGeneration
    )
    const attachSnapshots = [
      {
        browserPageId: 'popup-42',
        openerBrowserPageId: 'tab-1',
        openerPageHostGeneration: placement.pageHostGeneration,
        revision: 2,
        url: 'http://127.0.0.1:8000/post-done.html',
        title: 'Updated After Top-Level',
        loading: false
      }
    ]
    sync.adoptOpener('tab-1', placement.pageHostGeneration, attachSnapshots)
    sync.finish(attachSnapshots)
    const [reconciled] = pages.popups.forPages([{ browserPageId: 'tab-1' }])
    expect(reconciled).toMatchObject({
      remotePopupPageId: 'popup-42',
      openerBrowserPageId: 'tab-1',
      title: 'Updated After Top-Level',
      placement: nextPlacement
    })
    expect(reconciled.browserPageId).not.toBe('popup-42')
    expect(pages.popups.get('popup-42')).toBeUndefined()
  })
})
