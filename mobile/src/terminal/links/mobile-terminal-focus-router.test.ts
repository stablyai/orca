import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  clearPendingMobileTerminalLink,
  publishMobileTerminalLinkBridge,
  readPendingMobileTerminalLink,
  requestMobileTerminalLink
} from '../../components/markdown/links/markdown-terminal-link-handler'
import { mergeHostNameIdentity, withReportedDescriptor } from '../../host-catalog/host-name-identity'
import { StoredHostProfileSchema } from '../../host-catalog/host-profile'
import { readBridgeNativeVerbCall } from '../../mobile-web-shell/bridge/native-capabilities/bridge-native-verbs'
import { BRIDGE_TERMINAL_OPEN_VERB } from '../../mobile-web-shell/bridge/native-capabilities/bridge-terminal-open-verb'
import { createPageTerminalLinkBridge } from '../../mobile-web-shell/bridge/page-lifecycle/page-terminal-link-bridge'
import type { ConnectionState } from '../../transport/connection/connection-state'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import {
  acquireConnectedHostClient,
  buildDirectHostCandidate,
  computeRouteConnectDeadline,
  executeMobileClientFocusRequest,
  executeMobileTerminalLink,
  resolvePaneKeyFromFocusTabs
} from './mobile-terminal-focus-execution'

function fakeClient(
  initialState: ConnectionState,
  sendRequest?: RpcClient['sendRequest']
): {
  client: RpcClient
  setState: (next: ConnectionState) => void
} {
  let state: ConnectionState = initialState
  const client: RpcClient = {
    sendRequest:
      sendRequest ??
      (async () => ({ id: 'fake', ok: false, error: { code: 'not_implemented', message: 'fake' } })),
    subscribe: () => () => {},
    updateTerminalSubscriptionViewport: () => {},
    getState: () => state,
    getReconnectAttempt: () => 0,
    getLastConnectedAt: () => null,
    onStateChange: () => () => {},
    notifyForeground: () => {},
    close: () => {}
  }
  return { client, setState: (next) => { state = next } }
}

function makePool(
  entries: readonly { hostId: string; client: RpcClient }[],
  acquire?: (hostId: string) => RpcClient | null,
  release = vi.fn()
) {
  return {
    acquire: vi.fn(acquire ?? ((hostId: string) => entries.find((e) => e.hostId === hostId)?.client ?? null)),
    release,
    getAllClients: () => [...entries],
    subscribeAllHosts: () => () => {},
    subscribeHostState: () => () => {}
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

  it('shows an unsupported notice on WebView pages without the terminal-open grant instead of dropping into the pending store', () => {
    const callTerminalOpen = vi.fn(async () => ({ accepted: true }))
    const onUnsupported = vi.fn()

    publishMobileTerminalLinkBridge(
      createPageTerminalLinkBridge({
        hasTerminalOpenGrant: false,
        callTerminalOpen,
        defaultHostId: 'host-default',
        onUnsupported
      })
    )
    requestMobileTerminalLink({ environment: null, handle: 'term_older_shell' }, { hostId: 'host-1' })

    expect(onUnsupported).toHaveBeenCalledTimes(1)
    expect(callTerminalOpen).not.toHaveBeenCalled()
    expect(readPendingMobileTerminalLink()).toBeNull()

    // With the grant, clicks forward to native.terminal.open with defaultHostId fallback when origin is absent.
    publishMobileTerminalLinkBridge(
      createPageTerminalLinkBridge({
        hasTerminalOpenGrant: true,
        callTerminalOpen,
        defaultHostId: 'host-default',
        onUnsupported
      })
    )
    requestMobileTerminalLink({ environment: 'Build', handle: 'term_granted' }, null)

    expect(callTerminalOpen).toHaveBeenCalledWith({
      handle: 'term_granted',
      environment: 'Build',
      origin: { hostId: 'host-default' }
    })
    expect(readPendingMobileTerminalLink()).toBeNull()
  })

  it('skips relay discovery for origin-scoped terminal links while keeping it for named environments', async () => {
    const origin = fakeClient('connected')
    const collectCandidates = vi.fn(async () => {
      throw new Error('relay discovery must not run for origin-scoped terminal links')
    })
    const openTerminal = vi.fn(async () => ({ worktreeId: 'wt-origin', paneKey: 'tab-1:leaf-1' }))
    const navigateToPlace = vi.fn()

    const bareResult = await executeMobileTerminalLink({
      link: {
        id: 1,
        reference: { environment: null, handle: 'term_origin_fast' },
        origin: { hostId: 'host-origin', executionHost: 'runtime:env-1' }
      },
      isCurrent: () => true,
      rpcClients: {
        acquire: vi.fn(() => origin.client),
        release: vi.fn(),
        getAllClients: () => [{ hostId: 'host-origin', client: origin.client }],
        subscribeAllHosts: () => () => {},
        subscribeHostState: () => () => {}
      },
      collectCandidates,
      openTerminal,
      navigateToPlace
    })

    expect(bareResult).toEqual({ kind: 'navigated' })
    expect(collectCandidates).not.toHaveBeenCalled()
    expect(navigateToPlace).toHaveBeenCalledWith(
      { hostId: 'host-origin', executionHost: 'runtime:env-1' },
      'wt-origin',
      'tab-1:leaf-1'
    )

    // Named environments still invoke collectCandidates for freshness-aware host/relay discovery.
    const namedClient = fakeClient('connected')
    const collectNamed = vi.fn(async () => ({
      directHosts: [],
      relayedHosts: [
        {
          pairedHostId: 'host-relay',
          executionHost: 'runtime:env-build' as const,
          name: 'Build Box'
        }
      ],
      clientsByHostId: new Map([['host-relay', namedClient.client]])
    }))
    navigateToPlace.mockReset()

    const namedResult = await executeMobileTerminalLink({
      link: {
        id: 2,
        reference: { environment: 'Build Box', handle: 'term_named' },
        origin: { hostId: 'host-origin' }
      },
      isCurrent: () => true,
      rpcClients: {
        acquire: vi.fn(() => namedClient.client),
        release: vi.fn(),
        getAllClients: () => [{ hostId: 'host-relay', client: namedClient.client }],
        subscribeAllHosts: () => () => {},
        subscribeHostState: () => () => {}
      },
      collectCandidates: collectNamed,
      openTerminal,
      navigateToPlace
    })

    expect(namedResult).toEqual({ kind: 'navigated' })
    expect(collectNamed).toHaveBeenCalledTimes(1)
    expect(navigateToPlace).toHaveBeenCalledWith(
      { hostId: 'host-relay', executionHost: 'runtime:env-build' },
      'wt-origin',
      'tab-1:leaf-1'
    )
  })

  it('reserves connection budget for alternate routes and yields when an alternate reconnects while keeping full budget on single routes', async () => {
    // Budget helper keeps full deadline for a single host and divides remaining time across distinct hosts.
    expect(
      computeRouteConnectDeadline({
        now: 1_000,
        deadline: 11_000,
        remainingPlaces: [{ hostId: 'host-a' }]
      })
    ).toBe(11_000)
    expect(
      computeRouteConnectDeadline({
        now: 1_000,
        deadline: 11_000,
        remainingPlaces: [
          { hostId: 'host-a', executionHost: 'runtime:env-1' },
          { hostId: 'host-a' }
        ]
      })
    ).toBe(11_000)
    expect(
      computeRouteConnectDeadline({
        now: 1_000,
        deadline: 11_000,
        remainingPlaces: [
          { hostId: 'host-a', executionHost: 'runtime:env-1' },
          { hostId: 'host-b', executionHost: 'runtime:env-1' }
        ]
      })
    ).toBe(6_000)

    // Disconnected route A must not starve alternate route B: when B reconnects during the wait,
    // execution switches to B with remaining deadline intact and opens the terminal.
    const hostA = fakeClient('disconnected')
    const hostB = fakeClient('disconnected')
    const stateListeners = new Map<string, Set<(state: ConnectionState) => void>>()
    const release = vi.fn()
    let bConnectedTimer: ReturnType<typeof setTimeout> | null = null
    const acquire = vi.fn((hostId: string) => {
      if (hostId === 'host-a' && bConnectedTimer === null) {
        bConnectedTimer = setTimeout(() => {
          hostB.setState('connected')
          for (const listener of stateListeners.get('host-b') ?? []) {
            listener('connected')
          }
        }, 15)
      }
      return hostId === 'host-a' ? hostA.client : hostB.client
    })
    const openTerminal = vi.fn(
      async (_client: RpcClient, _handle: string, _isCurrent: () => boolean, deadline: number) => {
        if (Date.now() >= deadline) {
          return {
            failure: {
              reason: 'unreachable' as const,
              surface: 'terminal' as const,
              beforeEffects: true
            }
          }
        }
        return { worktreeId: 'wt-alt', paneKey: 'tab-alt:leaf-alt' }
      }
    )
    const navigateToPlace = vi.fn()

    const result = await executeMobileTerminalLink({
      link: {
        id: 3,
        reference: { environment: 'Build Box', handle: 'term_alt_1' },
        origin: null
      },
      isCurrent: () => true,
      openTimeoutMs: 400,
      rpcClients: {
        acquire,
        release,
        getAllClients: () => [
          { hostId: 'host-a', client: hostA.client },
          { hostId: 'host-b', client: hostB.client }
        ],
        subscribeAllHosts: () => () => {},
        subscribeHostState: (hostId, listener) => {
          let listeners = stateListeners.get(hostId)
          if (!listeners) {
            listeners = new Set()
            stateListeners.set(hostId, listeners)
          }
          listeners.add(listener)
          return () => listeners.delete(listener)
        }
      },
      collectCandidates: async () => ({
        directHosts: [],
        relayedHosts: [
          {
            pairedHostId: 'host-a',
            executionHost: 'runtime:env-build-a' as const,
            name: 'Build Box',
            installationId: 'install-shared'
          },
          {
            pairedHostId: 'host-b',
            executionHost: 'runtime:env-build-b' as const,
            name: 'Build Box',
            installationId: 'install-shared'
          }
        ],
        clientsByHostId: new Map([
          ['host-a', hostA.client],
          ['host-b', hostB.client]
        ])
      }),
      openTerminal,
      navigateToPlace
    })

    expect(result).toEqual({ kind: 'navigated' })
    expect(openTerminal).toHaveBeenCalledTimes(1)
    expect(navigateToPlace).toHaveBeenCalledWith(
      { hostId: 'host-b', executionHost: 'runtime:env-build-b' },
      'wt-alt',
      'tab-alt:leaf-alt'
    )
    expect(release).toHaveBeenCalledWith('host-a', expect.any(Object))

    // Even when route B does not connect until after route A's reserved budget expires,
    // route A stops at its share so route B still has opening budget before the shared deadline.
    const slowA = fakeClient('disconnected')
    const laterB = fakeClient('disconnected')
    const navigateLater = vi.fn()
    const openLater = vi.fn(
      async (_client: RpcClient, _handle: string, _isCurrent: () => boolean, deadline: number) => {
        if (Date.now() >= deadline) {
          return {
            failure: {
              reason: 'unreachable' as const,
              surface: 'terminal' as const,
              beforeEffects: true
            }
          }
        }
        return { worktreeId: 'wt-later', paneKey: 'tab-later:leaf-later' }
      }
    )
    const laterResult = await executeMobileTerminalLink({
      link: {
        id: 4,
        reference: { environment: 'Build Box', handle: 'term_alt_2' },
        origin: null
      },
      isCurrent: () => true,
      openTimeoutMs: 120,
      rpcClients: {
        acquire: vi.fn((hostId: string) => {
          if (hostId === 'host-b') {
            laterB.setState('connected')
            return laterB.client
          }
          return slowA.client
        }),
        release: vi.fn(),
        getAllClients: () => [
          { hostId: 'host-a', client: slowA.client },
          { hostId: 'host-b', client: laterB.client }
        ],
        subscribeAllHosts: () => () => {},
        subscribeHostState: () => () => {}
      },
      collectCandidates: async () => ({
        directHosts: [],
        relayedHosts: [
          {
            pairedHostId: 'host-a',
            executionHost: 'runtime:env-build-a' as const,
            name: 'Build Box',
            installationId: 'install-shared'
          },
          {
            pairedHostId: 'host-b',
            executionHost: 'runtime:env-build-b' as const,
            name: 'Build Box',
            installationId: 'install-shared'
          }
        ],
        clientsByHostId: new Map([
          ['host-a', slowA.client],
          ['host-b', laterB.client]
        ])
      }),
      openTerminal: openLater,
      navigateToPlace: navigateLater
    })

    expect(laterResult).toEqual({ kind: 'navigated' })
    expect(openLater).toHaveBeenCalledTimes(1)
    expect(navigateLater).toHaveBeenCalledWith(
      { hostId: 'host-b', executionHost: 'runtime:env-build-b' },
      'wt-later',
      'tab-later:leaf-later'
    )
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
    // A single remaining pane whose explicit terminal differs from target.handle must be rejected.
    expect(
      resolvePaneKeyFromFocusTabs(
        [{ type: 'terminal', id: 'tab-1', leafId: 'leaf-b', terminal: 'term_b' }],
        { handle: 'term_a', tabId: 'tab-1' }
      )
    ).toBeUndefined()
  })

  it('continues to alternate routes when client-focus acquisition fails instead of fabricating a pane key from leafId', async () => {
    const unreachable = fakeClient('disconnected')
    const reachable = fakeClient('connected', async (method, _params, options) =>
      method === 'session.tabs.list' && options?.envelope?.executionHost === 'runtime:env-build-b'
        ? {
            id: 'tabs-1',
            ok: true,
            result: {
              tabs: [{ type: 'terminal', id: 'tab-1', parentTabId: 'tab-1', leafId: 'leaf-1', terminal: 'term_alt' }]
            }
          }
        : { id: 'err', ok: false, error: { code: 'not_found', message: 'missing' } }
    )
    const navigateToPlace = vi.fn()
    const release = vi.fn()

    const navigated = await executeMobileClientFocusRequest({
      originHostId: 'host-origin',
      originClient: unreachable.client,
      requestTimeoutMs: 120,
      target: {
        handle: 'term_alt',
        worktreeId: 'wt-1',
        tabId: 'tab-1',
        leafId: 'leaf-1',
        environmentName: 'Build Box'
      },
      rpcClients: makePool(
        [{ hostId: 'host-a', client: unreachable.client }],
        (hostId) => (hostId === 'host-a' ? unreachable.client : reachable.client),
        release
      ),
      collectCandidates: async () => ({
        directHosts: [],
        relayedHosts: [
          { pairedHostId: 'host-a', executionHost: 'runtime:env-build-a' as const, name: 'Build Box', installationId: 'inst-build' },
          { pairedHostId: 'host-b', executionHost: 'runtime:env-build-b' as const, name: 'Build Box', installationId: 'inst-build' }
        ],
        clientsByHostId: new Map([['host-a', unreachable.client]])
      }),
      navigateToPlace
    })

    expect(navigated).toBe(true)
    expect(navigateToPlace).toHaveBeenCalledTimes(1)
    expect(navigateToPlace).toHaveBeenCalledWith(
      { hostId: 'host-b', executionHost: 'runtime:env-build-b' },
      'wt-1',
      'tab-1:leaf-1'
    )

    // When every route fails acquisition, never navigate even when leafId is present.
    navigateToPlace.mockReset()
    const failed = await executeMobileClientFocusRequest({
      originHostId: 'host-origin',
      originClient: unreachable.client,
      requestTimeoutMs: 40,
      target: {
        handle: 'term_dead',
        worktreeId: 'wt-1',
        tabId: 'tab-1',
        leafId: 'leaf-1',
        environmentName: 'Build Box'
      },
      rpcClients: makePool([{ hostId: 'host-a', client: unreachable.client }], () => unreachable.client),
      collectCandidates: async () => ({
        directHosts: [],
        relayedHosts: [
          { pairedHostId: 'host-a', executionHost: 'runtime:env-build-a' as const, name: 'Build Box', installationId: 'inst-build' }
        ],
        clientsByHostId: new Map([['host-a', unreachable.client]])
      }),
      navigateToPlace
    })

    expect(failed).toBe(false)
    expect(navigateToPlace).not.toHaveBeenCalled()
  })

  it('bounds discovery under the focus request deadline and rejects navigation after expiry', async () => {
    const origin = fakeClient('connected')
    const targetHost = fakeClient('connected')
    const navigateToPlace = vi.fn()
    let discoveryFinished = false

    const navigated = await executeMobileClientFocusRequest({
      originHostId: 'host-origin',
      originClient: origin.client,
      requestTimeoutMs: 40,
      target: {
        handle: 'term_slow',
        worktreeId: 'wt-1',
        tabId: 'tab-1',
        leafId: 'leaf-1',
        environmentName: 'Build Box'
      },
      rpcClients: {
        acquire: vi.fn(() => targetHost.client),
        release: vi.fn(),
        getAllClients: () => [{ hostId: 'host-build', client: targetHost.client }],
        subscribeAllHosts: () => () => {},
        subscribeHostState: () => () => {}
      },
      collectCandidates: async () => {
        await new Promise((resolve) => setTimeout(resolve, 120))
        discoveryFinished = true
        return {
          directHosts: [
            {
              hostId: 'host-build',
              name: 'Build Box',
              runtimeId: 'rt-build',
              installationId: 'inst-build',
              hasLiveStatus: true
            }
          ],
          relayedHosts: [],
          clientsByHostId: new Map([['host-build', targetHost.client]])
        }
      },
      navigateToPlace
    })

    expect(navigated).toBe(false)
    expect(discoveryFinished).toBe(false)
    expect(navigateToPlace).not.toHaveBeenCalled()
    // Ensure late discovery settlement still never triggers navigation.
    await new Promise((resolve) => setTimeout(resolve, 130))
    expect(navigateToPlace).not.toHaveBeenCalled()
  })

  it('discovers identities for disconnected paired hosts before rejecting and keeps live identity authoritative after reconnect', async () => {
    const origin = fakeClient('connected')
    const ciHost = fakeClient('disconnected')
    const otherHost = fakeClient('disconnected')
    const release = vi.fn()
    const navigateToPlace = vi.fn()

    const navigated = await executeMobileClientFocusRequest({
      originHostId: 'host-origin',
      originClient: origin.client,
      requestTimeoutMs: 400,
      target: {
        handle: 'term_ci_1',
        worktreeId: 'wt-ci',
        tabId: 'tab-ci',
        leafId: 'leaf-ci',
        targetRuntimeId: 'runtime-build',
        environmentId: 'env-build',
        environmentName: 'Build'
      },
      rpcClients: {
        acquire: vi.fn((hostId: string) => {
          if (hostId === 'host-ci') {
            ciHost.setState('connected')
            return ciHost.client
          }
          otherHost.setState('connected')
          return otherHost.client
        }),
        release,
        getAllClients: () => [
          ...(ciHost.client.getState() === 'connected'
            ? [{ hostId: 'host-ci', client: ciHost.client }]
            : []),
          ...(otherHost.client.getState() === 'connected'
            ? [{ hostId: 'host-other', client: otherHost.client }]
            : [])
        ],
        subscribeAllHosts: () => () => {},
        subscribeHostState: () => () => {}
      },
      collectCandidates: async () => ({
        directHosts: [
          {
            hostId: 'host-ci',
            name: 'CI',
            runtimeId: null,
            installationId: null,
            hasLiveStatus: false
          },
          {
            hostId: 'host-other',
            name: 'Other',
            runtimeId: null,
            installationId: null,
            hasLiveStatus: false
          }
        ],
        relayedHosts: [],
        clientsByHostId: new Map()
      }),
      probeHostIdentity: async (hostId) =>
        hostId === 'host-ci'
          ? {
              runtimeId: 'runtime-build',
              installationId: 'inst-build',
              machineName: 'build-box'
            }
          : {
              runtimeId: 'runtime-other',
              installationId: 'inst-other',
              machineName: 'other-box'
            },
      navigateToPlace
    })

    expect(navigated).toBe(true)
    expect(navigateToPlace).toHaveBeenCalledWith({ hostId: 'host-ci' }, 'wt-ci', 'tab-ci:leaf-ci')
    expect(release).toHaveBeenCalledWith('host-other', expect.any(Object))
    expect(release).toHaveBeenCalledWith('host-ci', expect.any(Object))

    // StoredHostProfile retains lastKnownRuntimeId/lastKnownInstallationId across disconnects and re-pairs.
    const stored = StoredHostProfileSchema.parse({
      id: 'host-ci',
      name: 'CI',
      endpoint: 'https://ci.example:4000',
      publicKeyB64: 'pk-ci',
      lastConnected: 100
    })
    const reported = withReportedDescriptor(stored, {
      machineName: 'build-box',
      platform: 'linux',
      runtimeId: 'runtime-old',
      installationId: 'inst-build'
    })
    expect(reported.lastKnownRuntimeId).toBe('runtime-old')
    expect(reported.lastKnownInstallationId).toBe('inst-build')
    expect(mergeHostNameIdentity(stored, reported)).toMatchObject({
      lastKnownRuntimeId: 'runtime-old',
      lastKnownInstallationId: 'inst-build'
    })

    // Disconnected candidate uses retained verified identities; live status overrides stale retained identity after reconnect.
    expect(
      buildDirectHostCandidate({
        hostId: 'host-ci',
        name: 'CI',
        profile: reported
      })
    ).toMatchObject({
      runtimeId: 'runtime-old',
      installationId: 'inst-build',
      hasLiveStatus: false
    })
    expect(
      buildDirectHostCandidate({
        hostId: 'host-ci',
        name: 'CI',
        liveStatus: {
          runtimeId: 'runtime-restarted',
          machineName: 'build-box-2',
          hostDescriptor: { installationId: 'inst-build' }
        },
        profile: reported
      })
    ).toMatchObject({
      runtimeId: 'runtime-restarted',
      installationId: 'inst-build',
      machineName: 'build-box-2',
      hasLiveStatus: true
    })
  })
})
