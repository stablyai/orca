import { describe, expect, it, vi } from 'vitest'
import {
  BROWSER_CLIENT_HOST_RUNTIME_CAPABILITY,
  BROWSER_CLIENT_PAGE_METADATA_RUNTIME_CAPABILITY,
  BROWSER_CLIENT_POPUP_STATE_RUNTIME_CAPABILITY
} from '../../../../shared/browser/runtime/browser-runtime-capabilities'
import { BROWSER_CLIENT_AUTOMATION_HOST_CAPABILITY } from '../../../../shared/browser/client-hosting/browser-client-automation-protocol'
import {
  BROWSER_CLIENT_POPUP_PAGES_HOST_CAPABILITY,
  BrowserClientPopupStateParams
} from '../../../../shared/browser/client-hosting/browser-client-popup-protocol'
import type { BrowserClientHostCommandEvent } from '../../../../shared/browser/client-hosting/browser-client-host-protocol'
import { getBrowserHostLeaseRegistry } from '../../browser-host/leases/browser-host-lease-registry-instance'
import { BROWSER_CLIENT_HOST_POPUP_STATE_METHOD } from '../../rpc/methods/browser/browser-client-host-popup-state'
import type { RpcContext } from '../../rpc/core'
import type { RpcCallerIdentity } from '../../rpc/callers/rpc-caller-identity'
import { BrowserClientPageQueries } from './browser-client-page-queries'
import {
  closeBrowserPageWithoutEngine,
  closeRuntimeBrowserClientPopup
} from './browser-client-page-close'
import { routeRuntimeBrowserClientAutomation } from './runtime-browser-client-automation'
import { getRuntimeBrowserPageRegistry } from './runtime-browser-page-registry'
import { retainRuntimeBrowserClientPageRecord } from './runtime-browser-client-page-release'
import { BrowserError } from '../../../browser/browser-error'
import { orcadClientPageCommand } from '../../../orcad/browser-providers/orcad-client-page-commands'
import type { RuntimeBrowserCommandHost } from '../commands/browser-command-contracts'

const LOCAL_CLI_CALLER: RpcCallerIdentity = { kind: 'local-cli' }

function createFakeRuntime(runtimeId = 'runtime-linux') {
  return {
    getRuntimeId: () => runtimeId,
    notifyBrowserPageList: vi.fn(),
    markClientHostedPagesReconciled: vi.fn(),
    registerSubscriptionCleanup: vi.fn(),
    resolveBrowserExecutionHostKeyForWorkspace: vi.fn(async () => ({
      status: 'resolved' as const,
      executionHostKey: 'exec-1'
    }))
  }
}

function createPopupStateContext(
  runtime: ReturnType<typeof createFakeRuntime>,
  overrides: Partial<
    Pick<RpcContext, 'pairedDeviceId' | 'connectionId' | 'clientCapabilities'>
  > = {}
): RpcContext {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: popupState handler reads only these context fields.
  return {
    runtime,
    pairedDeviceId: 'device-1',
    connectionId: 'conn-1',
    clientKind: 'runtime',
    clientCapabilities: [
      BROWSER_CLIENT_HOST_RUNTIME_CAPABILITY,
      BROWSER_CLIENT_PAGE_METADATA_RUNTIME_CAPABILITY,
      BROWSER_CLIENT_POPUP_STATE_RUNTIME_CAPABILITY
    ],
    ...overrides
  } as unknown as RpcContext
}

function callPopupState(rawParams: unknown, context: RpcContext) {
  return BROWSER_CLIENT_HOST_POPUP_STATE_METHOD.handler(
    BrowserClientPopupStateParams.parse(rawParams),
    context
  )
}

function settleCommand(
  leases: ReturnType<typeof getBrowserHostLeaseRegistry>,
  event: BrowserClientHostCommandEvent,
  result:
    | { status: 'completed'; value?: unknown }
    | { status: 'failed'; errorCode: string; errorMessage?: string },
  connection: { connectionId: string; pairedDeviceId: string } = {
    connectionId: 'conn-1',
    pairedDeviceId: 'device-1'
  }
) {
  const { type: _type, command: _command, ...params } = event
  leases.settleClientPageCommand(
    {
      authorityEpoch: event.authorityEpoch,
      browserHostClientId: event.browserHostClientId,
      browserHostGeneration: event.browserHostGeneration,
      connectionId: connection.connectionId,
      pairedDeviceId: connection.pairedDeviceId
    },
    { ...params, result }
  )
}

function setupHostedOpener(options: { hostCapabilities?: string[] } = {}) {
  const runtime = createFakeRuntime()
  const leases = getBrowserHostLeaseRegistry(runtime)
  const pages = getRuntimeBrowserPageRegistry(runtime)
  const delivered: BrowserClientHostCommandEvent[] = []
  const handle = leases.attach({
    browserHostClientId: 'desktop-1',
    connectionId: 'conn-1',
    pairedDeviceId: 'device-1',
    hostCapabilities: options.hostCapabilities ?? [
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
  const createdCmd = leases.issueClientPageCommand(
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
  settleCommand(leases, createdCmd.event, { status: 'completed' })
  delivered.length = 0
  const opener = pages.publishClientPage({
    browserPageId: 'tab-1',
    workspaceId: 'repo::/worktree',
    browserProfileId: 'default',
    executionHostKey: 'exec-1',
    placement,
    pairedDeviceId: 'device-1',
    url: 'http://127.0.0.1:8000/',
    title: 'POST popup from same-origin iframe',
    loading: false,
    active: true
  })
  return { runtime, leases, pages, handle, placement, opener, delivered }
}

describe('client-hosted ephemeral popups on remote host', () => {
  it('lists, shows, drives, updates, and closes a paired-desktop popup on an engine-free host without persisting it', async () => {
    const { runtime, leases, pages, placement, delivered } = setupHostedOpener()
    const rpcContext = createPopupStateContext(runtime)

    // 1. Desktop opens blank popup from same-origin iframe, then POST form navigates it.
    expect(
      callPopupState(
        {
          browserHostClientId: placement.browserHostClientId,
          browserHostGeneration: placement.browserHostGeneration,
          browserPageId: 'popup-42',
          openerBrowserPageId: 'tab-1',
          openerPageHostGeneration: placement.pageHostGeneration,
          revision: 1,
          state: 'open',
          url: 'about:blank',
          title: '',
          loading: true
        },
        rpcContext
      )
    ).toEqual({ accepted: true })

    expect(
      callPopupState(
        {
          browserHostClientId: placement.browserHostClientId,
          browserHostGeneration: placement.browserHostGeneration,
          browserPageId: 'popup-42',
          openerBrowserPageId: 'tab-1',
          openerPageHostGeneration: placement.pageHostGeneration,
          revision: 2,
          state: 'open',
          url: 'http://127.0.0.1:8000/popup.html',
          title: 'popup',
          loading: false
        },
        rpcContext
      )
    ).toEqual({ accepted: true })

    // Ephemeral popups must never appear in persistent top-level page lists (serveBrowserTabs / persistence).
    expect(pages.everyPage().map((p) => p.browserPageId)).toEqual(['tab-1'])
    expect(pages.pagesOf('repo::/worktree').map((p) => p.browserPageId)).toEqual(['tab-1'])

    // 2. Engine-free BrowserClientPageQueries lists and shows popup-42 with openerBrowserPageId.
    const queries = new BrowserClientPageQueries(
      {
        getAgentBrowserBridge: () => null,
        resolveBrowserWorkspace: async () => ({ id: 'repo::/worktree' }),
        getRuntimeBrowserPageRegistry: () => pages,
        markHeadlessBrowserSessionTabActive: vi.fn(),
        notifyHeadlessBrowserSessionTabsChanged: vi.fn(),
        notifyBrowserPageList: vi.fn()
      },
      (id) => ({ id, label: 'Default' }),
      null
    )

    const listed = await queries.browserTabList({ worktree: 'id:repo::/worktree' })
    expect(listed.tabs).toHaveLength(2)
    expect(listed.tabs[0]).toMatchObject({ browserPageId: 'tab-1', index: 0, active: true })
    expect(listed.tabs[1]).toMatchObject({
      browserPageId: 'popup-42',
      index: 1,
      url: 'http://127.0.0.1:8000/popup.html',
      title: 'popup',
      active: false,
      openerBrowserPageId: 'tab-1'
    })

    const allWorktrees = await queries.browserTabList({})
    expect(allWorktrees.tabs.map((t) => t.browserPageId)).toEqual(['tab-1', 'popup-42'])

    const shown = await queries.browserTabShow({ page: 'popup-42' })
    expect(shown.tab).toMatchObject({
      browserPageId: 'popup-42',
      openerBrowserPageId: 'tab-1',
      url: 'http://127.0.0.1:8000/popup.html',
      title: 'popup'
    })

    // 3. Automation commands (snapshot/fill/click/screenshot) route to opener placement with popupPageId.
    const routePromise = routeRuntimeBrowserClientAutomation({
      method: 'browser.snapshot',
      params: { page: 'popup-42' },
      caller: LOCAL_CLI_CALLER,
      pages,
      leases,
      hasLocalBrowser: () => false,
      canPlacePairedPage: () => true,
      resolveWorkspace: async () => ({ id: 'repo::/worktree' })
    })
    await vi.waitFor(() => expect(delivered).toHaveLength(1))
    expect(delivered[0]).toMatchObject({
      browserPageId: 'tab-1',
      pageHostGeneration: placement.pageHostGeneration,
      command: {
        type: 'automation',
        method: 'browser.snapshot',
        popupPageId: 'popup-42',
        params: { page: 'popup-42' }
      }
    })
    settleCommand(leases, delivered[0], {
      status: 'completed',
      value: { snapshot: 'Popup loaded by POST.' }
    })
    expect(await routePromise).toEqual({
      handled: true,
      result: { snapshot: 'Popup loaded by POST.' }
    })

    // 4. `orca tab close --page popup-42` sends closePopup to opener and leaves opener tab live.
    const closePromise = closeBrowserPageWithoutEngine(
      {
        getRuntimeBrowserPageRegistry: () => pages,
        getBrowserHostLeaseRegistry: () => leases,
        notifyHeadlessBrowserSessionTabsChanged: vi.fn(),
        notifyBrowserPageList: vi.fn(),
        resolveBrowserWorkspace: async () => ({ id: 'repo::/worktree' })
      },
      { page: 'popup-42' },
      () => new BrowserError('browser_unavailable', 'unavailable')
    )
    await Promise.resolve()
    expect(delivered).toHaveLength(2)
    expect(delivered[1]).toMatchObject({
      browserPageId: 'tab-1',
      pageHostGeneration: placement.pageHostGeneration,
      command: {
        type: 'closePopup',
        popupPageId: 'popup-42'
      }
    })
    settleCommand(leases, delivered[1], { status: 'completed', value: { closed: true } })
    expect(await closePromise).toEqual({ closed: true })
    expect(pages.popups.get('popup-42')).toBeUndefined()
    expect(pages.getPage('tab-1')).toBeDefined()
  })

  it('enforces opener auth, capability gating, max 4 popups, top-level collision protection, redaction, and lifecycle cleanup', () => {
    const { runtime, pages, placement } = setupHostedOpener()
    const validCtx = createPopupStateContext(runtime)
    const baseParams = {
      browserHostClientId: placement.browserHostClientId,
      browserHostGeneration: placement.browserHostGeneration,
      openerBrowserPageId: 'tab-1',
      openerPageHostGeneration: placement.pageHostGeneration,
      revision: 1,
      state: 'open' as const,
      url: 'https://example.com/p',
      title: 'Popup',
      loading: false
    }

    // Missing capability fails closed.
    expect(() =>
      callPopupState(
        { ...baseParams, browserPageId: 'popup-1' },
        createPopupStateContext(runtime, {
          clientCapabilities: [BROWSER_CLIENT_HOST_RUNTIME_CAPABILITY]
        })
      )
    ).toThrow('browser_client_popup_state_capability_required')

    // Wrong pairedDeviceId fails opener authorization.
    expect(() =>
      callPopupState(
        { ...baseParams, browserPageId: 'popup-1' },
        createPopupStateContext(runtime, { pairedDeviceId: 'attacker-device' })
      )
    ).toThrow()

    // Top-level page id collision never shadows the top-level page; popup gets a distinct public id.
    pages.publishClientPage({
      browserPageId: 'popup-99',
      workspaceId: 'repo::/worktree',
      browserProfileId: 'default',
      executionHostKey: 'exec-1',
      placement: { ...placement, pageHostGeneration: 9 },
      pairedDeviceId: 'device-1',
      url: 'https://top-level.example',
      loading: false,
      active: false
    })
    expect(callPopupState({ ...baseParams, browserPageId: 'popup-99' }, validCtx)).toEqual({
      accepted: true
    })
    expect(pages.popups.get('popup-99')).toBeUndefined()
    const [disambiguated99] = pages.popups.forPages([{ browserPageId: 'tab-1' }])
    expect(disambiguated99).toMatchObject({
      remotePopupPageId: 'popup-99',
      openerBrowserPageId: 'tab-1'
    })
    expect(disambiguated99.browserPageId).not.toBe('popup-99')
    expect(
      callPopupState(
        { ...baseParams, browserPageId: 'popup-99', state: 'closed', revision: 2 },
        validCtx
      )
    ).toEqual({ accepted: true })

    // Redaction strips Kagi bearer token and chrome-extension:// URLs/titles.
    expect(
      callPopupState(
        {
          ...baseParams,
          browserPageId: 'popup-1',
          url: 'https://kagi.com/search?token=secret-token&q=orca',
          title: 'https://kagi.com/search?token=secret-token&q=orca'
        },
        validCtx
      )
    ).toEqual({ accepted: true })
    expect(pages.popups.get('popup-1')).toMatchObject({
      url: 'https://kagi.com/search?q=orca',
      title: 'https://kagi.com/search?q=orca'
    })
    expect(
      callPopupState(
        {
          ...baseParams,
          browserPageId: 'popup-2',
          url: 'chrome-extension://abcdefghijklmnop/secret.html',
          title: 'Extension Secret'
        },
        validCtx
      )
    ).toEqual({ accepted: true })
    expect(pages.popups.get('popup-2')).toMatchObject({
      url: 'about:blank',
      title: ''
    })

    // Max 4 popups per opener: 3rd and 4th succeed, 5th is rejected.
    expect(callPopupState({ ...baseParams, browserPageId: 'popup-3' }, validCtx)).toEqual({
      accepted: true
    })
    expect(callPopupState({ ...baseParams, browserPageId: 'popup-4' }, validCtx)).toEqual({
      accepted: true
    })
    expect(callPopupState({ ...baseParams, browserPageId: 'popup-5' }, validCtx)).toEqual({
      accepted: false
    })
    expect(pages.popups.get('popup-5')).toBeUndefined()

    // Lease fence via retainRuntimeBrowserClientPageRecord clears ephemeral popups while retaining opener.
    expect(retainRuntimeBrowserClientPageRecord(runtime, 'tab-1', placement)).toBe(true)
    expect(pages.getPage('tab-1')).toBeDefined()
    expect(pages.popups.get('popup-1')).toBeUndefined()
    expect(pages.popups.get('popup-4')).toBeUndefined()

    // Profile switch / placement replacement clears ephemeral popups.
    expect(
      pages.popups.upsert('tab-1', placement, {
        browserPageId: 'popup-10',
        url: 'https://example.com',
        title: 'Popup 10',
        loading: false,
        revision: 1
      })
    ).toBe(true)
    pages.replaceClientPagePlacement('tab-1', placement, { ...placement, pageHostGeneration: 2 })
    expect(pages.popups.get('popup-10')).toBeUndefined()
  })

  it('refuses popup commands when peer lacks client-popup-pages-v1 capability and syncs popup inventory on reconnect', async () => {
    const { leases, pages, placement } = setupHostedOpener({
      hostCapabilities: ['webview', BROWSER_CLIENT_AUTOMATION_HOST_CAPABILITY]
    })
    pages.popups.upsert('tab-1', placement, {
      browserPageId: 'popup-42',
      url: 'http://127.0.0.1:8000/popup.html',
      title: 'popup',
      loading: false,
      revision: 1
    })

    await expect(
      routeRuntimeBrowserClientAutomation({
        method: 'browser.snapshot',
        params: { page: 'popup-42' },
        caller: LOCAL_CLI_CALLER,
        pages,
        leases,
        hasLocalBrowser: () => false,
        canPlacePairedPage: () => true,
        resolveWorkspace: async () => ({ id: 'repo::/worktree' })
      })
    ).rejects.toMatchObject({ code: 'browser_command_unavailable' })

    expect(() =>
      leases.issueClientPageCommand(
        {
          authorityRuntimeId: leases.authorityRuntimeId,
          authorityEpoch: leases.authorityEpoch,
          browserPageId: 'tab-1',
          browserHostClientId: placement.browserHostClientId,
          browserHostGeneration: placement.browserHostGeneration,
          pageHostGeneration: placement.pageHostGeneration
        },
        { type: 'closePopup', popupPageId: 'popup-42' }
      )
    ).toThrow(/client-hosted popup commands/)

    // Reconnect inventory sync updates live popups and drops closed ones.
    pages.popups.syncForLease(placement.browserHostClientId, placement.browserHostGeneration, [
      {
        browserPageId: 'popup-77',
        openerBrowserPageId: 'tab-1',
        openerPageHostGeneration: placement.pageHostGeneration,
        revision: 3,
        url: 'http://127.0.0.1:8000/popup.html',
        title: 'popup',
        loading: false
      }
    ])
    expect(pages.popups.get('popup-42')).toBeUndefined()
    expect(pages.popups.get('popup-77')).toMatchObject({
      browserPageId: 'popup-77',
      openerBrowserPageId: 'tab-1',
      url: 'http://127.0.0.1:8000/popup.html',
      title: 'popup'
    })
  })

  it('handles orcad browserTabClose (--page and --index with/without engine), screencast, profileShow, annotations, and switch on popups', async () => {
    const { leases, pages, placement, delivered } = setupHostedOpener()
    pages.popups.upsert('tab-1', placement, {
      browserPageId: 'popup-42',
      url: 'http://127.0.0.1:8000/popup.html',
      title: 'popup',
      loading: false,
      revision: 1
    })
    const forward = vi.fn(async (_args: unknown[], name?: string) => {
      if (name === 'browserTabList') {
        return { tabs: [] }
      }
      throw new BrowserError('browser_tab_not_found', 'engine should not handle client popup')
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the host methods exercised by orcadClientPageCommand are provided.
    const host = {
      getAgentBrowserBridge: () => null,
      getRuntimeBrowserPageRegistry: () => pages,
      getBrowserHostLeaseRegistry: () => leases,
      resolveBrowserWorkspace: async () => ({ id: 'repo::/worktree' }),
      markHeadlessBrowserSessionTabActive: vi.fn(),
      notifyHeadlessBrowserSessionTabsChanged: vi.fn(),
      notifyBrowserPageList: vi.fn(),
      readBrowserTabBar: () => []
    } as unknown as RuntimeBrowserCommandHost

    // Screencast, annotations, and switch reject cleanly; profileShow succeeds on popup-42.
    const callOrcad = (
      name: string,
      engineReady: boolean,
      params: Record<string, unknown>
    ): Promise<unknown> => {
      const handler = orcadClientPageCommand(host, name, forward, () => engineReady)
      if (!handler) {
        throw new Error(`expected orcad handler for ${name}`)
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: dynamic command dispatch in test invokes with the command's own params.
      return (handler as (input: Record<string, unknown>) => Promise<unknown>)(params)
    }
    await expect(callOrcad('browserScreencast', true, { page: 'popup-42' })).rejects.toMatchObject({
      code: 'browser_error'
    })
    await expect(
      callOrcad('browserTabAnnotations', true, { page: 'popup-42' })
    ).rejects.toMatchObject({
      code: 'browser_annotations_unavailable'
    })
    await expect(
      callOrcad('browserTabSwitch', true, { page: 'popup-42', worktree: 'id:repo::/worktree' })
    ).rejects.toMatchObject({ code: 'browser_error' })
    await expect(
      callOrcad('browserTabProfileShow', true, { page: 'popup-42' })
    ).resolves.toMatchObject({
      browserPageId: 'popup-42',
      profileId: 'default',
      profileLabel: 'Default'
    })

    // Engine-enabled orcad browserTabClose by --page closes popup without forwarding to local engine.
    const closeByPage = callOrcad('browserTabClose', true, { page: 'popup-42' })
    await vi.waitFor(() => expect(delivered).toHaveLength(1))
    expect(delivered[0].command).toEqual({ type: 'closePopup', popupPageId: 'popup-42' })
    settleCommand(leases, delivered[0], { status: 'completed', value: { closed: true } })
    await expect(closeByPage).resolves.toEqual({ closed: true })
    expect(pages.popups.get('popup-42')).toBeUndefined()

    // Engine-free orcad browserTabClose by --index closes popup at logical index 1.
    pages.popups.upsert('tab-1', placement, {
      browserPageId: 'popup-43',
      url: 'http://127.0.0.1:8000/popup.html',
      title: 'popup 2',
      loading: false,
      revision: 1
    })
    const closeByIndex = callOrcad('browserTabClose', false, {
      index: 1,
      worktree: 'id:repo::/worktree'
    })
    await vi.waitFor(() => expect(delivered).toHaveLength(2))
    expect(delivered[1].command).toEqual({ type: 'closePopup', popupPageId: 'popup-43' })
    settleCommand(leases, delivered[1], { status: 'completed', value: { closed: true } })
    await expect(closeByIndex).resolves.toEqual({ closed: true })
    expect(pages.popups.get('popup-43')).toBeUndefined()
  })

  it('clears stale ghost popup on browser_tab_not_found and preserves post-ready/adopted popups across reconnect', async () => {
    const { leases, pages, placement, delivered } = setupHostedOpener()
    pages.popups.upsert('tab-1', placement, {
      browserPageId: 'popup-50',
      url: 'http://127.0.0.1:8000/popup.html',
      title: 'ghost',
      loading: false,
      revision: 1
    })
    const ghostPopup = pages.popups.get('popup-50')!
    const closePromise = closeRuntimeBrowserClientPopup(
      { getRuntimeBrowserPageRegistry: () => pages, getBrowserHostLeaseRegistry: () => leases },
      ghostPopup
    )
    await Promise.resolve()
    settleCommand(leases, delivered[0], {
      status: 'failed',
      errorCode: 'browser_tab_not_found',
      errorMessage: 'Browser page popup-50 was not found'
    })
    await expect(closePromise).rejects.toMatchObject({ code: 'browser_tab_not_found' })
    expect(pages.popups.get('popup-50')).toBeUndefined()

    // Reconnect attach sync race: post-ready open survives and post-ready close is not resurrected.
    pages.popups.upsert('tab-1', placement, {
      browserPageId: 'popup-60',
      url: 'http://127.0.0.1:8000/old.html',
      title: 'Old',
      loading: false,
      revision: 1
    })
    const sync = pages.popups.beginAttachSync(
      placement.browserHostClientId,
      placement.browserHostGeneration
    )
    // Simulate post-ready live open + post-ready live close before sync.finish(preAttachInventory).
    pages.popups.upsert('tab-1', placement, {
      browserPageId: 'popup-61',
      url: 'http://127.0.0.1:8000/new.html',
      title: 'Post Ready',
      loading: false,
      revision: 1
    })
    pages.popups.close('popup-60', 'tab-1', placement, 2)
    sync.finish([
      {
        browserPageId: 'popup-60',
        openerBrowserPageId: 'tab-1',
        openerPageHostGeneration: placement.pageHostGeneration,
        revision: 1,
        url: 'http://127.0.0.1:8000/old.html',
        title: 'Old',
        loading: false
      }
    ])
    expect(pages.popups.get('popup-61')).toMatchObject({ title: 'Post Ready' })
    expect(pages.popups.get('popup-60')).toBeUndefined()

    // Adoption / reclaimPage generation bump carries surviving popups through finish() without resurrecting live closes.
    const nextPlacement = { ...placement, pageHostGeneration: 9 }
    pages.replaceClientPagePlacement('tab-1', placement, nextPlacement)
    expect(pages.popups.get('popup-61')).toBeUndefined()
    const adoptSnapshots = [
      {
        browserPageId: 'popup-88',
        openerBrowserPageId: 'tab-1',
        openerPageHostGeneration: placement.pageHostGeneration,
        revision: 3,
        url: 'http://127.0.0.1:8000/popup.html',
        title: 'Survived Restart',
        loading: false
      },
      {
        browserPageId: 'popup-89',
        openerBrowserPageId: 'tab-1',
        openerPageHostGeneration: placement.pageHostGeneration,
        revision: 3,
        url: 'http://127.0.0.1:8000/closed.html',
        title: 'Closed After Ready',
        loading: false
      }
    ]
    const adoptSync = pages.popups.beginAttachSync(
      nextPlacement.browserHostClientId,
      nextPlacement.browserHostGeneration
    )
    adoptSync.adoptOpener('tab-1', placement.pageHostGeneration, adoptSnapshots)
    expect(pages.popups.close('popup-89', 'tab-1', nextPlacement, 4)).toBe(true)
    adoptSync.finish(adoptSnapshots)
    expect(pages.popups.get('popup-88')).toMatchObject({
      browserPageId: 'popup-88',
      title: 'Survived Restart',
      placement: nextPlacement
    })
    expect(pages.popups.get('popup-89')).toBeUndefined()
  })

  it('disambiguates identical popup-<wcId> across multiple paired desktops without clobbering either', async () => {
    const { leases, pages, placement: placement1, delivered: delivered1 } = setupHostedOpener()
    const delivered2: BrowserClientHostCommandEvent[] = []
    const handle2 = leases.attach({
      browserHostClientId: 'desktop-2',
      connectionId: 'conn-2',
      pairedDeviceId: 'device-2',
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
        authorityEpoch: handle2.lease.authorityEpoch,
        browserHostClientId: handle2.lease.browserHostClientId,
        browserHostGeneration: handle2.lease.browserHostGeneration,
        pairedDeviceId: 'device-2'
      },
      (event) => delivered2.push(event)
    )
    const placement2 = leases.placeClientPage('tab-2', 'desktop-2')
    if (placement2.kind !== 'client') {
      throw new Error('expected client placement 2')
    }
    leases.grantExecutionHost(
      {
        authorityEpoch: handle2.lease.authorityEpoch,
        browserHostClientId: handle2.lease.browserHostClientId,
        browserHostGeneration: handle2.lease.browserHostGeneration,
        pairedDeviceId: 'device-2'
      },
      'exec-1'
    )
    const create2 = leases.issueClientPageCommand(
      {
        authorityRuntimeId: leases.authorityRuntimeId,
        authorityEpoch: leases.authorityEpoch,
        browserPageId: 'tab-2',
        browserHostClientId: placement2.browserHostClientId,
        browserHostGeneration: placement2.browserHostGeneration,
        pageHostGeneration: placement2.pageHostGeneration
      },
      {
        type: 'createPage',
        browserProfileId: 'default',
        executionHostKey: 'exec-1',
        workspaceId: 'repo::/worktree'
      }
    )
    settleCommand(
      leases,
      create2.event,
      { status: 'completed' },
      {
        connectionId: 'conn-2',
        pairedDeviceId: 'device-2'
      }
    )
    delivered2.length = 0
    pages.publishClientPage({
      browserPageId: 'tab-2',
      workspaceId: 'repo::/worktree',
      browserProfileId: 'default',
      executionHostKey: 'exec-1',
      placement: placement2,
      pairedDeviceId: 'device-2',
      url: 'http://127.0.0.1:8000/two',
      title: 'Desktop 2 Tab',
      loading: false,
      active: false
    })

    // Both desktops open local popup-42 simultaneously.
    expect(
      pages.popups.upsert('tab-1', placement1, {
        browserPageId: 'popup-42',
        url: 'http://127.0.0.1:8000/one-popup',
        title: 'Desktop 1 Popup',
        loading: false,
        revision: 1
      })
    ).toBe(true)
    expect(
      pages.popups.upsert('tab-2', placement2, {
        browserPageId: 'popup-42',
        url: 'http://127.0.0.1:8000/two-popup',
        title: 'Desktop 2 Popup',
        loading: false,
        revision: 1
      })
    ).toBe(true)

    const allPopups = pages.popups.forPages([
      { browserPageId: 'tab-1' },
      { browserPageId: 'tab-2' }
    ])
    expect(allPopups).toHaveLength(2)
    const popup1 = allPopups.find((p) => p.openerBrowserPageId === 'tab-1')!
    const popup2 = allPopups.find((p) => p.openerBrowserPageId === 'tab-2')!
    expect(popup1.browserPageId).toBe('popup-42')
    expect(popup2.browserPageId).not.toBe('popup-42')
    expect(popup2.remotePopupPageId).toBe('popup-42')

    // Automation targeting desktop 2's disambiguated id dispatches desktop 2's local popup-42.
    const route2 = routeRuntimeBrowserClientAutomation({
      method: 'browser.snapshot',
      params: { page: popup2.browserPageId },
      caller: LOCAL_CLI_CALLER,
      pages,
      leases,
      hasLocalBrowser: () => false,
      canPlacePairedPage: () => true,
      resolveWorkspace: async () => ({ id: 'repo::/worktree' })
    })
    await vi.waitFor(() => expect(delivered2).toHaveLength(1))
    expect(delivered1).toHaveLength(0)
    expect(delivered2[0]).toMatchObject({
      browserPageId: 'tab-2',
      command: {
        type: 'automation',
        popupPageId: 'popup-42',
        params: { page: 'popup-42' }
      }
    })
    settleCommand(
      leases,
      delivered2[0],
      { status: 'completed', value: { browserPageId: 'popup-42', snapshot: 'two' } },
      { connectionId: 'conn-2', pairedDeviceId: 'device-2' }
    )
    await expect(route2).resolves.toEqual({
      handled: true,
      result: { browserPageId: popup2.browserPageId, snapshot: 'two' }
    })

    // Closing desktop 2's popup leaves desktop 1's popup-42 intact.
    expect(pages.popups.close('popup-42', 'tab-2', placement2, 2)).toBe(true)
    expect(pages.popups.get(popup2.browserPageId)).toBeUndefined()
    expect(pages.popups.get('popup-42')).toMatchObject({ openerBrowserPageId: 'tab-1' })
  })
})
