import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  clearPendingMobileTerminalLink,
  publishMobileTerminalLinkBridge,
  readPendingMobileTerminalLink,
  requestMobileTerminalLink
} from '../../components/markdown/links/markdown-terminal-link-handler'
import { readBridgeNativeVerbCall } from '../../mobile-web-shell/bridge/native-capabilities/bridge-native-verbs'
import { BRIDGE_TERMINAL_OPEN_VERB } from '../../mobile-web-shell/bridge/native-capabilities/bridge-terminal-open-verb'
import type { ConnectionState } from '../../transport/connection/connection-state'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import {
  acquireConnectedHostClient,
  executeMobileClientFocusRequest,
  resolvePaneKeyFromFocusTabs
} from './mobile-terminal-focus-execution'

function fakeClient(initialState: ConnectionState): {
  client: RpcClient
  setState: (next: ConnectionState) => void
} {
  let state: ConnectionState = initialState
  const client: RpcClient = {
    sendRequest: async () => ({
      id: 'fake',
      ok: false,
      error: { code: 'not_implemented', message: 'fake' }
    }),
    subscribe: () => () => {},
    updateTerminalSubscriptionViewport: () => {},
    getState: () => state,
    getReconnectAttempt: () => 0,
    getLastConnectedAt: () => null,
    onStateChange: () => () => {},
    notifyForeground: () => {},
    close: () => {}
  }
  return {
    client,
    setState: (next) => {
      state = next
    }
  }
}

describe('MobileTerminalFocusRouter helpers and WebView bridge', () => {
  afterEach(() => {
    publishMobileTerminalLinkBridge(null)
    const pending = readPendingMobileTerminalLink()
    if (pending) {
      clearPendingMobileTerminalLink(pending.id)
    }
  })

  it('forwards WebView terminal link taps through the published bridge while preserving native store path', () => {
    const forwarded: unknown[] = []
    publishMobileTerminalLinkBridge((reference, origin) => {
      forwarded.push({ reference, origin })
    })

    requestMobileTerminalLink(
      { environment: 'Build Server', handle: 'term_item_1' },
      { hostId: 'host-1', executionHost: 'runtime:env-build' }
    )
    expect(forwarded).toEqual([
      {
        reference: { environment: 'Build Server', handle: 'term_item_1' },
        origin: { hostId: 'host-1', executionHost: 'runtime:env-build' }
      }
    ])
    expect(readPendingMobileTerminalLink()).toBeNull()

    // Native runtime without a published bridge writes to the local store.
    publishMobileTerminalLinkBridge(null)
    requestMobileTerminalLink({ environment: null, handle: 'term_native_2' }, { hostId: 'host-1' })
    expect(readPendingMobileTerminalLink()).toMatchObject({
      reference: { environment: null, handle: 'term_native_2' },
      origin: { hostId: 'host-1' }
    })

    // Bridge verb validation accepts valid payloads and rejects malformed terminal handles.
    const validCall = readBridgeNativeVerbCall({
      method: BRIDGE_TERMINAL_OPEN_VERB,
      granted: [BRIDGE_TERMINAL_OPEN_VERB],
      params: {
        handle: 'term_item_1',
        environment: 'Build Server',
        origin: { hostId: 'host-1', executionHost: 'runtime:env-build' }
      }
    })
    expect(validCall.ok).toBe(true)

    const invalidHandle = readBridgeNativeVerbCall({
      method: BRIDGE_TERMINAL_OPEN_VERB,
      granted: [BRIDGE_TERMINAL_OPEN_VERB],
      params: {
        handle: 'not_a_handle',
        environment: null,
        origin: null
      }
    })
    expect(invalidHandle).toMatchObject({ ok: false, refusal: 'invalid-params' })
  })

  it('acquires an unconnected paired host, waits until connected, and releases when done', async () => {
    const host = fakeClient('disconnected')
    let registered = false
    const allListeners = new Set<() => void>()
    const stateListeners = new Set<(state: ConnectionState) => void>()

    const release = vi.fn()
    const acquire = vi.fn(() => {
      setTimeout(() => {
        registered = true
        host.setState('connected')
        for (const listener of allListeners) {
          listener()
        }
        for (const listener of stateListeners) {
          listener('connected')
        }
      }, 10)
      return null
    })

    const acquired = await acquireConnectedHostClient(
      {
        acquire,
        release,
        getAllClients: () => (registered ? [{ hostId: 'host-idle', client: host.client }] : []),
        subscribeAllHosts: (listener) => {
          allListeners.add(listener)
          return () => allListeners.delete(listener)
        },
        subscribeHostState: (_hostId, listener) => {
          stateListeners.add(listener)
          return () => stateListeners.delete(listener)
        }
      },
      'host-idle',
      () => true,
      Date.now() + 2_000
    )

    expect(acquire).toHaveBeenCalledTimes(1)
    expect(acquired?.client).toBe(host.client)
    acquired?.release()
    expect(release).toHaveBeenCalledTimes(1)
  })

  it('resolves origin-only focus requests immediately without awaiting relay discovery', async () => {
    const origin = fakeClient('connected')
    const collectCandidates = vi.fn(async () => {
      throw new Error('relay discovery must not run for origin-only requests')
    })
    const navigateToPlace = vi.fn()

    const navigated = await executeMobileClientFocusRequest({
      originHostId: 'host-origin',
      originClient: origin.client,
      target: {
        handle: 'term_origin_1',
        worktreeId: 'wt-1',
        tabId: 'tab-1',
        leafId: 'leaf-1'
      },
      rpcClients: {
        acquire: vi.fn(() => origin.client),
        release: vi.fn(),
        getAllClients: () => [{ hostId: 'host-origin', client: origin.client }],
        subscribeAllHosts: () => () => {},
        subscribeHostState: () => () => {}
      },
      collectCandidates,
      navigateToPlace
    })

    expect(navigated).toBe(true)
    expect(collectCandidates).not.toHaveBeenCalled()
    expect(navigateToPlace).toHaveBeenCalledWith({ hostId: 'host-origin' }, 'wt-1', 'tab-1:leaf-1')
  })

  it('reports navigated: false when paneKey fails to resolve', async () => {
    const origin = fakeClient('connected')
    const navigateToPlace = vi.fn()

    const navigated = await executeMobileClientFocusRequest({
      originHostId: 'host-origin',
      originClient: origin.client,
      target: {
        handle: 'term_missing',
        worktreeId: 'wt-1',
        tabId: 'tab-1',
        leafId: null
      },
      rpcClients: {
        acquire: vi.fn(() => origin.client),
        release: vi.fn(),
        getAllClients: () => [{ hostId: 'host-origin', client: origin.client }],
        subscribeAllHosts: () => () => {},
        subscribeHostState: () => () => {}
      },
      resolvePaneKey: async () => undefined,
      collectCandidates: vi.fn(async () => ({
        directHosts: [],
        relayedHosts: [],
        clientsByHostId: new Map()
      })),
      navigateToPlace
    })

    expect(navigated).toBe(false)
    expect(navigateToPlace).not.toHaveBeenCalled()
  })

  it('matches terminal handle before parent tab when leafId is null in split panes', () => {
    const tabs = [
      {
        type: 'terminal',
        id: 'tab-split-a',
        parentTabId: 'tab-split',
        leafId: 'leaf-a',
        terminal: 'term_a'
      },
      {
        type: 'terminal',
        id: 'tab-split-b',
        parentTabId: 'tab-split',
        leafId: 'leaf-b',
        terminal: 'term_b'
      }
    ]

    expect(resolvePaneKeyFromFocusTabs(tabs, { handle: 'term_b', tabId: 'tab-split' })).toBe(
      'tab-split:leaf-b'
    )
    // In a split tab where no pane matches the requested handle, do not pick the wrong sibling pane.
    expect(
      resolvePaneKeyFromFocusTabs(tabs, { handle: 'term_unknown', tabId: 'tab-split' })
    ).toBeUndefined()
    // Single-pane parent tab still falls back cleanly when handle is absent on the tab entry.
    expect(
      resolvePaneKeyFromFocusTabs(
        [{ type: 'terminal', id: 'tab-single', leafId: 'leaf-only', terminal: null }],
        { handle: 'term_single', tabId: 'tab-single' }
      )
    ).toBe('tab-single:leaf-only')
  })
})
