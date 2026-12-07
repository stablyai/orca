import { afterEach, describe, expect, it, vi } from 'vitest'
import type { MobileRelayHost } from '../../../../src/shared/remote-runtime/relay/mobile-relay-hosts-contract'
import {
  coordinateHostStackNavigation,
  HOST_SESSION_ROUTE,
  type HostStackNavigationOptions,
  type HostStackNavigationState,
  type HostStackRootNavigation,
  type HostStackRouter,
  type PendingHostStackNavigation
} from '../../navigation/host-stack-navigation'
import { resetHostStackTargetAcknowledgementsForTest } from '../../navigation/host-stack-target-acknowledgement'
import type { ConnectionState } from '../../transport/connection/connection-state'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import {
  collectRelayedHostCandidates,
  executeMobileClientFocusRequest,
  executeMobileTerminalLink
} from './mobile-terminal-focus-execution'

function createDeferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

function fakeClient(initialState: ConnectionState, sendRequest?: RpcClient['sendRequest']) {
  let state: ConnectionState = initialState
  const client: RpcClient = {
    sendRequest:
      sendRequest ??
      (async () => ({
        id: 'fake',
        ok: false,
        error: { code: 'not_implemented', message: 'fake' }
      })),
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
    setState: (next: ConnectionState) => {
      state = next
    }
  }
}

function makePool(entries: readonly { hostId: string; client: RpcClient }[]) {
  const allListeners = new Set<() => void>()
  const stateListeners = new Map<string, Set<(state: ConnectionState) => void>>()
  return {
    acquire: vi.fn((hostId: string) => entries.find((e) => e.hostId === hostId)?.client ?? null),
    release: vi.fn(),
    getAllClients: () => [...entries],
    subscribeAllHosts: (listener: () => void) => {
      allListeners.add(listener)
      return () => allListeners.delete(listener)
    },
    subscribeHostState: (hostId: string, listener: (state: ConnectionState) => void) => {
      let set = stateListeners.get(hostId)
      if (!set) {
        set = new Set()
        stateListeners.set(hostId, set)
      }
      set.add(listener)
      return () => set.delete(listener)
    },
    emitHostState: (hostId: string, state: ConnectionState) => {
      for (const listener of stateListeners.get(hostId) ?? []) {
        listener(state)
      }
      for (const listener of allListeners) {
        listener()
      }
    }
  }
}

function makeRelayHost(
  hostId: `runtime:${string}`,
  label: string,
  installationId: string
): MobileRelayHost {
  return { hostId, label, health: 'available', relay: 'ready', installationId }
}

function makeTabsResponse(terminal: string) {
  return {
    id: 'tabs-ok',
    ok: true as const,
    result: {
      tabs: [{ type: 'terminal', id: 'tab-1', parentTabId: 'tab-1', leafId: 'leaf-1', terminal }]
    }
  }
}

function makeFakeNavigation(initialState: HostStackNavigationState) {
  let state = initialState
  const listeners = new Set<() => void>()
  const dispatch = vi.fn()
  const navigation: HostStackRootNavigation = {
    addListener: (_event, listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    dispatch,
    getState: () => state
  }
  const router: HostStackRouter = { push: vi.fn(), replace: vi.fn() }
  return {
    navigation,
    router,
    dispatch,
    emitState: (nextState: HostStackNavigationState) => {
      state = nextState
      for (const listener of listeners) {
        listener()
      }
    }
  }
}

describe('CodeRabbit round-7 mobile terminal focus invariants', () => {
  afterEach(() => {
    vi.useRealTimers()
    resetHostStackTargetAcknowledgementsForTest()
  })

  it('keeps the active RPC budget when an offline alternate arrives, queues it as fallback, and shrinks only once it reconnects', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(10_000)

    const origin = fakeClient('connected')
    const slowSuccessA = fakeClient('connected', async (method, _params, options) => {
      if (method === 'session.tabs.list' && options?.envelope?.executionHost === 'runtime:env-a') {
        await new Promise((resolve) => setTimeout(resolve, 800))
        return makeTabsResponse('term_slow_ok')
      }
      return { id: 'err', ok: false, error: { code: 'not_found', message: 'missing' } }
    })
    const offlineB = fakeClient('disconnected', async (method, _params, options) => {
      if (method === 'session.tabs.list' && options?.envelope?.executionHost === 'runtime:env-b') {
        return makeTabsResponse('term_alt_ok')
      }
      return { id: 'err', ok: false, error: { code: 'not_found', message: 'missing' } }
    })
    const pool = makePool([
      { hostId: 'desktop-a', client: slowSuccessA.client },
      { hostId: 'desktop-b', client: offlineB.client }
    ])

    // 1. Offline B discovered at 700ms must not cut A's 1,000ms budget (A succeeds at 800ms).
    const lateOfflineRelay = createDeferred<MobileRelayHost[]>()
    const navFocus = vi.fn(() => Promise.resolve(true))
    const focusPromise = executeMobileClientFocusRequest({
      originHostId: 'host-origin',
      originClient: origin.client,
      requestTimeoutMs: 2_000,
      target: {
        handle: 'term_slow_ok',
        worktreeId: 'wt-1',
        tabId: 'tab-1',
        leafId: 'leaf-1',
        environmentId: 'env-a'
      },
      rpcClients: pool,
      collectCandidates: async (_clients, deadline) => ({
        directHosts: [],
        ...(await collectRelayedHostCandidates({
          relayClients: [
            {
              hostId: 'desktop-a',
              readAll: async () => [makeRelayHost('runtime:env-a', 'Build Box', 'inst-shared')]
            },
            { hostId: 'desktop-b', readAll: () => lateOfflineRelay.promise }
          ],
          deadline
        })),
        clientsByHostId: new Map([
          ['desktop-a', slowSuccessA.client],
          ['desktop-b', offlineB.client]
        ])
      }),
      navigateToPlace: navFocus
    })
    // Past initial discovery wait (1000ms) + 700ms into A's remaining 1000ms budget.
    await vi.advanceTimersByTimeAsync(1_700)
    lateOfflineRelay.resolve([makeRelayHost('runtime:env-b', 'Build Box', 'inst-shared')])
    await vi.advanceTimersByTimeAsync(150)
    await expect(focusPromise).resolves.toBe(true)
    expect(navFocus).toHaveBeenCalledWith(
      { hostId: 'desktop-a', executionHost: 'runtime:env-a' },
      'wt-1',
      'tab-1:leaf-1',
      expect.any(Object)
    )

    // 2. Same invariant for terminal links: offline B stays queued and rescues if A fails, or shrinks once B reconnects.
    const hangingA = fakeClient('connected', () => new Promise<never>(() => {}))
    const reconnectingB = fakeClient('disconnected', async () => makeTabsResponse('term_recon'))
    const reconPool = makePool([
      { hostId: 'desktop-a', client: hangingA.client },
      { hostId: 'desktop-b', client: reconnectingB.client }
    ])
    const lateReconRelay = createDeferred<MobileRelayHost[]>()
    const navRecon = vi.fn(() => Promise.resolve(true))
    const linkPromise = executeMobileTerminalLink({
      link: { id: 701, reference: { environment: 'env-a', handle: 'term_recon' }, origin: null },
      isCurrent: () => true,
      openTimeoutMs: 2_000,
      rpcClients: reconPool,
      collectCandidates: async (_clients, deadline) => ({
        directHosts: [],
        ...(await collectRelayedHostCandidates({
          relayClients: [
            {
              hostId: 'desktop-a',
              readAll: async () => [makeRelayHost('runtime:env-a', 'Build Box', 'inst-shared')]
            },
            { hostId: 'desktop-b', readAll: () => lateReconRelay.promise }
          ],
          deadline
        })),
        clientsByHostId: new Map([
          ['desktop-a', hangingA.client],
          ['desktop-b', reconnectingB.client]
        ])
      }),
      openTerminal: async (client) => {
        const res = await client.sendRequest('session.tabs.list', { worktree: 'id:wt-1' })
        return res.ok
          ? { worktreeId: 'wt-1', paneKey: 'tab-1:leaf-1' }
          : { failure: { reason: 'unreachable', surface: 'terminal', beforeEffects: true } }
      },
      navigateToPlace: navRecon
    })
    await vi.advanceTimersByTimeAsync(1_400)
    lateReconRelay.resolve([makeRelayHost('runtime:env-b', 'Build Box', 'inst-shared')])
    await vi.advanceTimersByTimeAsync(200)
    // Still hanging on A while B is offline; once B reconnects at 1,600ms (past A's 1,500ms fair share), A aborts immediately and B wins.
    reconnectingB.setState('connected')
    reconPool.emitHostState('desktop-b', 'connected')
    await expect(linkPromise).resolves.toEqual({ kind: 'navigated' })
    expect(navRecon).toHaveBeenCalledWith(
      { hostId: 'desktop-b', executionHost: 'runtime:env-b' },
      'wt-1',
      'tab-1:leaf-1',
      expect.any(Object)
    )
  })

  it('aborts deferred navigation immediately when a newer terminal link starts before resolving a route', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(30_000)

    const hostA = fakeClient('connected')
    const pool = makePool([{ hostId: 'host-a', client: hostA.client }])
    const fakeNav = makeFakeNavigation({
      key: 'root',
      index: 0,
      routes: [{ key: 'home-1', name: 'index' }]
    })
    let pending: PendingHostStackNavigation | null = null
    let currentGen = 1
    const linkAbortA = new AbortController()
    const navStarted = createDeferred<void>()
    let capturedNavSignal: AbortSignal | undefined

    const tapA = executeMobileTerminalLink({
      link: {
        id: 702,
        reference: { environment: null, handle: 'term_a' },
        origin: { hostId: 'host-a' }
      },
      isCurrent: () => currentGen === 1,
      signal: linkAbortA.signal,
      openTimeoutMs: 5_000,
      rpcClients: pool,
      collectCandidates: async () => ({
        directHosts: [],
        relayedHosts: [],
        clientsByHostId: new Map()
      }),
      openTerminal: async () => ({ worktreeId: 'wt-a', paneKey: 'tab-a:leaf-a' }),
      navigateToPlace: (place, worktreeId, paneKey, options?: HostStackNavigationOptions) => {
        capturedNavSignal = options?.signal
        navStarted.resolve()
        pending = coordinateHostStackNavigation(
          pending,
          fakeNav.navigation,
          fakeNav.router,
          place.hostId,
          {
            name: HOST_SESSION_ROUTE,
            params: { hostId: place.hostId, worktreeId, ...(paneKey ? { paneKey } : {}) }
          },
          false,
          options
        )
        return pending.outcome
      }
    })

    // Let Tap A reach deferred host mount wait.
    await navStarted.promise
    expect(capturedNavSignal?.aborted).toBe(false)

    // Tap B starts discovery and invalidates Tap A's generation + lifetime signal before reaching the coordinator.
    currentGen = 2
    linkAbortA.abort()

    expect(capturedNavSignal?.aborted).toBe(true)
    await expect(tapA).resolves.toEqual({ kind: 'stale' })

    // Even if host-a mounts immediately afterward, Tap A's deferred navigation was already cancelled and never dispatches.
    fakeNav.emitState({
      key: 'root',
      index: 1,
      routes: [
        { key: 'home-1', name: 'index' },
        {
          key: 'h-1',
          name: 'h',
          state: {
            key: 'host-stack-host-a',
            index: 0,
            routes: [
              { key: 'host-index-host-a', name: '[hostId]/index', params: { hostId: 'host-a' } }
            ]
          }
        }
      ]
    })
    expect(fakeNav.dispatch).not.toHaveBeenCalled()
  })

  it('speculatively connects a dormant reachable alternate during a stalled route without shortening for an offline alternate', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(50_000)

    // 1. Stalled connected route A (2s verify + stalling inventory) + dormant reachable alternate B (not in getAllClients until acquire).
    const origin = fakeClient('connected')
    const stalledA = fakeClient('connected', () => new Promise<never>(() => {}))
    const dormantB = fakeClient('disconnected', async (method, _params, options) => {
      if (method === 'session.tabs.list' && options?.envelope?.executionHost === 'runtime:env-b') {
        return makeTabsResponse('term_dormant_win')
      }
      return { id: 'err', ok: false, error: { code: 'not_found', message: 'missing' } }
    })
    const liveEntries: { hostId: string; client: RpcClient }[] = [
      { hostId: 'desktop-a', client: stalledA.client }
    ]
    const allListeners = new Set<() => void>()
    const stateListeners = new Map<string, Set<(state: ConnectionState) => void>>()
    let activeSpeculativeAcquisitions = 0
    const acquireCalls: string[] = []
    const releaseCalls: string[] = []
    const dormantPool = {
      acquire: vi.fn((hostId: string) => {
        acquireCalls.push(hostId)
        if (hostId === 'desktop-b') {
          activeSpeculativeAcquisitions += 1
          // Simulate asynchronous connection of dormant paired host B 400ms after acquire.
          setTimeout(() => {
            dormantB.setState('connected')
            if (!liveEntries.some((entry) => entry.hostId === 'desktop-b')) {
              liveEntries.push({ hostId: 'desktop-b', client: dormantB.client })
            }
            for (const listener of stateListeners.get('desktop-b') ?? []) {
              listener('connected')
            }
            for (const listener of allListeners) {
              listener()
            }
          }, 400)
          return null
        }
        return liveEntries.find((entry) => entry.hostId === hostId)?.client ?? null
      }),
      release: vi.fn((hostId: string) => {
        releaseCalls.push(hostId)
        if (hostId === 'desktop-b') {
          activeSpeculativeAcquisitions -= 1
        }
      }),
      getAllClients: () => [...liveEntries],
      subscribeAllHosts: (listener: () => void) => {
        allListeners.add(listener)
        return () => allListeners.delete(listener)
      },
      subscribeHostState: (hostId: string, listener: (state: ConnectionState) => void) => {
        let set = stateListeners.get(hostId)
        if (!set) {
          set = new Set()
          stateListeners.set(hostId, set)
        }
        set.add(listener)
        return () => set.delete(listener)
      }
    }

    const navDormant = vi.fn(() => Promise.resolve(true))
    const focusPromise = executeMobileClientFocusRequest({
      originHostId: 'host-origin',
      originClient: origin.client,
      requestTimeoutMs: 6_000,
      target: {
        handle: 'term_dormant_win',
        worktreeId: 'wt-1',
        tabId: 'tab-1',
        leafId: 'leaf-1',
        environmentId: 'env-a'
      },
      rpcClients: dormantPool,
      collectCandidates: async () => ({
        directHosts: [],
        relayedHosts: [
          {
            pairedHostId: 'desktop-a',
            executionHost: 'runtime:env-a',
            name: 'Build Box',
            installationId: 'inst-1',
            relay: 'ready'
          },
          {
            pairedHostId: 'desktop-b',
            executionHost: 'runtime:env-b',
            name: 'Build Box',
            installationId: 'inst-1',
            relay: 'ready'
          }
        ],
        clientsByHostId: new Map([['desktop-a', stalledA.client]])
      }),
      navigateToPlace: navDormant
    })

    // At 400ms B connects via speculative acquire, shrinking A's 6s budget to 3s; at 3s A times out and B succeeds immediately.
    await vi.advanceTimersByTimeAsync(3_100)
    await expect(focusPromise).resolves.toBe(true)
    expect(acquireCalls).toContain('desktop-b')
    expect(releaseCalls).toContain('desktop-b')
    expect(activeSpeculativeAcquisitions).toBe(0)
    expect(navDormant).toHaveBeenCalledWith(
      { hostId: 'desktop-b', executionHost: 'runtime:env-b' },
      'wt-1',
      'tab-1:leaf-1',
      expect.any(Object)
    )

    // 2. Dormant offline alternate is speculatively acquired, never connects, does not shorten slow A (4.5s / 6s), and releases cleanly.
    const slowA = fakeClient('connected', async (method, _params, options) => {
      if (method === 'session.tabs.list' && options?.envelope?.executionHost === 'runtime:env-a') {
        await new Promise((resolve) => setTimeout(resolve, 4_500))
        return makeTabsResponse('term_slow_a')
      }
      return { id: 'err', ok: false, error: { code: 'not_found', message: 'missing' } }
    })
    const offlinePool = makePool([{ hostId: 'desktop-a', client: slowA.client }])
    const navSlowA = vi.fn(() => Promise.resolve(true))
    const slowPromise = executeMobileClientFocusRequest({
      originHostId: 'host-origin',
      originClient: origin.client,
      requestTimeoutMs: 6_000,
      target: {
        handle: 'term_slow_a',
        worktreeId: 'wt-1',
        tabId: 'tab-1',
        leafId: 'leaf-1',
        environmentId: 'env-a'
      },
      rpcClients: offlinePool,
      collectCandidates: async () => ({
        directHosts: [],
        relayedHosts: [
          {
            pairedHostId: 'desktop-a',
            executionHost: 'runtime:env-a',
            name: 'Build Box',
            installationId: 'inst-2',
            relay: 'ready'
          },
          {
            pairedHostId: 'desktop-offline',
            executionHost: 'runtime:env-off',
            name: 'Build Box',
            installationId: 'inst-2',
            relay: 'ready'
          }
        ],
        clientsByHostId: new Map([['desktop-a', slowA.client]])
      }),
      navigateToPlace: navSlowA
    })

    await vi.advanceTimersByTimeAsync(4_600)
    await expect(slowPromise).resolves.toBe(true)
    expect(offlinePool.acquire).toHaveBeenCalledWith('desktop-offline', expect.any(Object))
    expect(offlinePool.release).toHaveBeenCalledWith('desktop-offline', expect.any(Object))
    expect(navSlowA).toHaveBeenCalledWith(
      { hostId: 'desktop-a', executionHost: 'runtime:env-a' },
      'wt-1',
      'tab-1:leaf-1',
      expect.any(Object)
    )
  })
})
