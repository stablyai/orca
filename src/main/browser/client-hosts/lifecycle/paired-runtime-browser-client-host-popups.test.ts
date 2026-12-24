import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { RemoteRuntimeTransportSubscriptionCallbacks } from '../../../../shared/remote-runtime/requests/remote-runtime-subscription-contract'
import {
  BROWSER_CLIENT_POPUP_PAGES_HOST_CAPABILITY,
  BROWSER_CLIENT_POPUP_STATE_METHOD,
  BROWSER_CLIENT_POPUP_TITLE_MAX_LENGTH,
  BROWSER_CLIENT_POPUP_URL_MAX_LENGTH
} from '../../../../shared/browser/client-hosting/browser-client-popup-protocol'
import { createBrowserClientHostAttachRequest } from './browser-client-host-attach-request'

const mocks = vi.hoisted(() => {
  const callbacks: RemoteRuntimeTransportSubscriptionCallbacks[] = []
  return {
    subscribe: vi.fn(),
    sendRequest: vi.fn(),
    callbacks
  }
})

vi.mock('../../../ipc/runtime-environments/shared-host-folder-scope', () => ({
  subscribePreparedRemoteRuntimeTransport: mocks.subscribe
}))

const { PairedRuntimeBrowserClientHost } = await import('./paired-runtime-browser-client-host')

function createFakeConnection() {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: subscribePreparedRemoteRuntimeTransport is mocked.
  return {} as never
}

beforeEach(() => {
  mocks.subscribe.mockReset()
  mocks.sendRequest.mockReset()
  mocks.callbacks.length = 0
  mocks.subscribe.mockImplementation(
    async (
      _selector: string,
      _conn: unknown,
      _method: string,
      _params: unknown,
      _timeoutMs: number,
      callbacks: RemoteRuntimeTransportSubscriptionCallbacks
    ) => {
      mocks.callbacks.push(callbacks)
      return {
        close: vi.fn(),
        sendRequest: mocks.sendRequest
      }
    }
  )
})

describe('PairedRuntimeBrowserClientHost popup negotiation and attach sanitization', () => {
  it('never leaks browser.clientHost.popupState RPCs to older servers without popupStateProtocolVersion', async () => {
    const host = new PairedRuntimeBrowserClientHost({
      environmentId: 'env-old',
      connection: createFakeConnection(),
      authorityRuntimeId: 'runtime-old',
      browserHostClientId: 'desktop-1',
      hostCapabilities: ['webview', BROWSER_CLIENT_POPUP_PAGES_HOST_CAPABILITY],
      handler: vi.fn(async () => ({ status: 'completed' as const }))
    })
    try {
      const startPromise = host.start()
      await vi.waitFor(() => expect(mocks.callbacks).toHaveLength(1))
      mocks.callbacks[0].onResponse({
        id: 'attach-1',
        ok: true,
        result: {
          type: 'ready',
          authorityEpoch: 'epoch-1',
          browserHostGeneration: 1,
          pageCommandProtocolVersion: 1
        },
        _meta: { runtimeId: 'runtime-old' }
      })
      await startPromise

      expect(host.popupStateNegotiated).toBe(false)
      const skipped = await host.sendPopupStateRequest({ browserPageId: 'popup-88' }, 5_000)
      expect(skipped).toBeNull()
      expect(mocks.sendRequest).not.toHaveBeenCalled()
    } finally {
      await host.close()
    }
  })

  it('sends browser.clientHost.popupState and invokes onCommandResultSettled after reclaimPage on capable servers', async () => {
    mocks.sendRequest.mockResolvedValue({
      id: 'rpc-1',
      ok: true,
      result: { accepted: true },
      _meta: { runtimeId: 'runtime-new' }
    })
    const settledCommands: string[] = []
    const host = new PairedRuntimeBrowserClientHost({
      environmentId: 'env-new',
      connection: createFakeConnection(),
      authorityRuntimeId: 'runtime-new',
      browserHostClientId: 'desktop-1',
      hostCapabilities: ['webview', BROWSER_CLIENT_POPUP_PAGES_HOST_CAPABILITY],
      getPageInventory: () => [],
      getPopupInventory: () => [],
      pageReconciliationProtocolVersion: 1,
      handler: vi.fn(async () => ({ status: 'completed' as const })),
      onCommandResultSettled: (command, result) => {
        if (result.status === 'completed') {
          settledCommands.push(
            `${command.command.type}:${command.browserPageId}:${command.pageHostGeneration}`
          )
        }
      }
    })
    try {
      const startPromise = host.start()
      await vi.waitFor(() => expect(mocks.callbacks).toHaveLength(1))
      mocks.callbacks[0].onResponse({
        id: 'attach-1',
        ok: true,
        result: {
          type: 'ready',
          authorityEpoch: 'epoch-2',
          browserHostGeneration: 2,
          pageCommandProtocolVersion: 1,
          pageInventoryProtocolVersion: 1,
          leaseReconnectProtocolVersion: 1,
          pageReconciliationProtocolVersion: 1,
          popupStateProtocolVersion: 1
        },
        _meta: { runtimeId: 'runtime-new' }
      })
      await startPromise

      expect(host.popupStateNegotiated).toBe(true)
      const response = await host.sendPopupStateRequest({ browserPageId: 'popup-88' }, 5_000)
      expect(response?.ok).toBe(true)
      expect(mocks.sendRequest).toHaveBeenCalledWith(
        BROWSER_CLIENT_POPUP_STATE_METHOD,
        { browserPageId: 'popup-88' },
        5_000
      )

      // Trigger reclaimPage command and verify onCommandResultSettled fires after commandResult resolves.
      mocks.callbacks[0].onResponse({
        id: 'cmd-1',
        ok: true,
        result: {
          type: 'command',
          authorityRuntimeId: 'runtime-new',
          authorityEpoch: 'epoch-2',
          browserHostClientId: 'desktop-1',
          browserHostGeneration: 2,
          browserPageId: 'tab-1',
          pageHostGeneration: 5,
          commandSequence: 1,
          commandId: 'reclaim-1',
          pageCommandProtocolVersion: 1,
          pageReconciliationProtocolVersion: 1,
          command: {
            type: 'reclaimPage',
            browserProfileId: 'default',
            executionHostKey: 'exec-1',
            previousAuthority: {
              authorityRuntimeId: 'runtime-new',
              authorityEpoch: 'epoch-1',
              browserHostClientId: 'desktop-1',
              browserHostGeneration: 1,
              pageHostGeneration: 1
            }
          }
        },
        _meta: { runtimeId: 'runtime-new' }
      })
      await vi.waitFor(() => expect(settledCommands).toEqual(['reclaimPage:tab-1:5']))
    } finally {
      await host.close()
    }
  })

  it('redacts, clamps, and validates attach popupInventory per-popup without wiping healthy popups', () => {
    const hugeUrl = `https://example.com/saml?data=${'a'.repeat(9_000)}`
    const hugeTitle = 'T'.repeat(5_000)
    const request = createBrowserClientHostAttachRequest({
      connection: createFakeConnection(),
      authorityRuntimeId: 'runtime-1',
      browserHostClientId: 'desktop-1',
      hostCapabilities: ['webview', BROWSER_CLIENT_POPUP_PAGES_HOST_CAPABILITY],
      pageCommandProtocolVersion: 1,
      pageInventoryProtocolVersion: 1,
      leaseReconnectProtocolVersion: 1,
      onPageCommand: () => ({ status: 'completed' }),
      getPageInventory: () => [],
      getPopupInventory: () => [
        {
          browserPageId: 'popup-10',
          openerBrowserPageId: 'tab-1',
          openerPageHostGeneration: 1,
          revision: 2,
          url: 'https://kagi.com/search?token=secret-kagi&q=orca',
          title: 'https://kagi.com/search?token=secret-kagi&q=orca',
          loading: false
        },
        {
          browserPageId: 'popup-11',
          openerBrowserPageId: 'tab-1',
          openerPageHostGeneration: 1,
          revision: 3,
          url: 'chrome-extension://abcdefghijklmnop/options.html',
          title: 'Secret Extension',
          loading: false
        },
        {
          browserPageId: 'popup-12',
          openerBrowserPageId: 'tab-1',
          openerPageHostGeneration: 1,
          revision: 4,
          url: hugeUrl,
          title: hugeTitle,
          loading: false
        },
        {
          browserPageId: 'invalid-popup-id',
          openerBrowserPageId: 'tab-1',
          openerPageHostGeneration: 1,
          revision: 1,
          url: 'https://example.com',
          title: 'Bad',
          loading: false
        }
      ]
    })

    expect(request.popupStateProtocolVersion).toBe(1)
    expect(request.params.popupInventory).toHaveLength(3)
    expect(request.params.popupInventory?.[0]).toMatchObject({
      browserPageId: 'popup-10',
      url: 'https://kagi.com/search?q=orca',
      title: 'https://kagi.com/search?q=orca'
    })
    expect(request.params.popupInventory?.[1]).toMatchObject({
      browserPageId: 'popup-11',
      url: 'about:blank',
      title: ''
    })
    expect(request.params.popupInventory?.[2]?.url.length).toBe(BROWSER_CLIENT_POPUP_URL_MAX_LENGTH)
    expect(request.params.popupInventory?.[2]?.title.length).toBe(
      BROWSER_CLIENT_POPUP_TITLE_MAX_LENGTH
    )
  })

  it('replays closed state on ready (and after reclaimPage) for popups that closed between attach snapshot and ready', async () => {
    mocks.sendRequest.mockResolvedValue({
      id: 'rpc-close',
      ok: true,
      result: { accepted: true },
      _meta: { runtimeId: 'runtime-new' }
    })
    let livePopups = [
      {
        browserPageId: 'popup-10',
        openerBrowserPageId: 'tab-1',
        openerPageHostGeneration: 1,
        revision: 2,
        url: 'http://127.0.0.1:8000/popup-10.html',
        title: 'Popup 10',
        loading: false
      },
      {
        browserPageId: 'popup-11',
        openerBrowserPageId: 'tab-1',
        openerPageHostGeneration: 1,
        revision: 3,
        url: 'http://127.0.0.1:8000/popup-11.html',
        title: 'Popup 11',
        loading: false
      }
    ]
    const host = new PairedRuntimeBrowserClientHost({
      environmentId: 'env-replay',
      connection: createFakeConnection(),
      authorityRuntimeId: 'runtime-new',
      browserHostClientId: 'desktop-1',
      hostCapabilities: ['webview', BROWSER_CLIENT_POPUP_PAGES_HOST_CAPABILITY],
      getPageInventory: () => [],
      getPopupInventory: () => livePopups,
      pageReconciliationProtocolVersion: 1,
      handler: vi.fn(async () => ({ status: 'completed' as const }))
    })
    try {
      const startPromise = host.start()
      await vi.waitFor(() => expect(mocks.callbacks).toHaveLength(1))

      // Popup-10 closes after attach snapshot was taken, before `ready` arrives.
      livePopups = [livePopups[1]]

      mocks.callbacks[0].onResponse({
        id: 'attach-1',
        ok: true,
        result: {
          type: 'ready',
          authorityEpoch: 'epoch-2',
          browserHostGeneration: 2,
          pageCommandProtocolVersion: 1,
          pageInventoryProtocolVersion: 1,
          leaseReconnectProtocolVersion: 1,
          pageReconciliationProtocolVersion: 1,
          popupStateProtocolVersion: 1
        },
        _meta: { runtimeId: 'runtime-new' }
      })
      await startPromise

      await vi.waitFor(() =>
        expect(mocks.sendRequest).toHaveBeenCalledWith(
          BROWSER_CLIENT_POPUP_STATE_METHOD,
          {
            browserHostClientId: 'desktop-1',
            browserHostGeneration: 2,
            browserPageId: 'popup-10',
            openerBrowserPageId: 'tab-1',
            openerPageHostGeneration: 1,
            revision: 3,
            state: 'closed',
            url: 'http://127.0.0.1:8000/popup-10.html',
            title: 'Popup 10',
            loading: false
          },
          15_000
        )
      )
      expect(mocks.sendRequest).toHaveBeenCalledTimes(1)

      // If tab-1 is subsequently reclaimed under generation 5, the closed state replays for generation 5 too.
      mocks.callbacks[0].onResponse({
        id: 'cmd-reclaim',
        ok: true,
        result: {
          type: 'command',
          authorityRuntimeId: 'runtime-new',
          authorityEpoch: 'epoch-2',
          browserHostClientId: 'desktop-1',
          browserHostGeneration: 2,
          browserPageId: 'tab-1',
          pageHostGeneration: 5,
          commandSequence: 1,
          commandId: 'reclaim-1',
          pageCommandProtocolVersion: 1,
          pageReconciliationProtocolVersion: 1,
          command: {
            type: 'reclaimPage',
            browserProfileId: 'default',
            executionHostKey: 'exec-1',
            previousAuthority: {
              authorityRuntimeId: 'runtime-new',
              authorityEpoch: 'epoch-1',
              browserHostClientId: 'desktop-1',
              browserHostGeneration: 1,
              pageHostGeneration: 1
            }
          }
        },
        _meta: { runtimeId: 'runtime-new' }
      })
      await vi.waitFor(() =>
        expect(mocks.sendRequest).toHaveBeenCalledWith(
          BROWSER_CLIENT_POPUP_STATE_METHOD,
          expect.objectContaining({
            browserPageId: 'popup-10',
            openerBrowserPageId: 'tab-1',
            openerPageHostGeneration: 5,
            revision: 3,
            state: 'closed',
            loading: false
          }),
          15_000
        )
      )
    } finally {
      await host.close()
    }
  })
})
