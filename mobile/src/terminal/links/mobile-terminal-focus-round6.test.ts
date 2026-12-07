import { afterEach, describe, expect, it, vi } from 'vitest'
import type { MobileRelayHost } from '../../../../src/shared/remote-runtime/relay/mobile-relay-hosts-contract'
import { directConnectionEpoch } from '../../query/host-status-query'
import type { ConnectionState } from '../../transport/connection/connection-state'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import {
  collectRelayedHostCandidates,
  executeMobileClientFocusRequest,
  executeMobileTerminalLink,
  probeAndRecordDirectHostIdentity
} from './mobile-terminal-focus-execution'

const NAV_OPTIONS = expect.objectContaining({
  deadline: expect.any(Number),
  signal: expect.any(AbortSignal)
})

function createDeferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

function fakeClient(
  initialState: ConnectionState,
  options?: {
    sendRequest?: RpcClient['sendRequest']
    lastConnectedAt?: number | null
    generation?: number
  }
) {
  let state: ConnectionState = initialState
  let lastConnectedAt: number | null = options?.lastConnectedAt ?? null
  let generation = options?.generation ?? 0
  const client: RpcClient = {
    sendRequest:
      options?.sendRequest ??
      (async () => ({
        id: 'fake',
        ok: false,
        error: { code: 'not_implemented', message: 'fake' }
      })),
    subscribe: () => () => {},
    updateTerminalSubscriptionViewport: () => {},
    getState: () => state,
    getReconnectAttempt: () => 0,
    getLastConnectedAt: () => lastConnectedAt,
    getGeneration: () => generation,
    onStateChange: () => () => {},
    notifyForeground: () => {},
    close: () => {}
  }
  return {
    client,
    setState: (next: ConnectionState) => {
      state = next
    },
    setEpoch: (nextConnectedAt: number | null, nextGen?: number) => {
      lastConnectedAt = nextConnectedAt
      if (nextGen !== undefined) {
        generation = nextGen
      }
    }
  }
}

function makePool(
  entries: readonly { hostId: string; client: RpcClient }[],
  acquire?: (hostId: string) => RpcClient | null
) {
  const allListeners = new Set<() => void>()
  const stateListeners = new Map<string, Set<(state: ConnectionState) => void>>()
  return {
    acquire: vi.fn(
      acquire ?? ((hostId: string) => entries.find((e) => e.hostId === hostId)?.client ?? null)
    ),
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

function makeScopedTabsClient(executionHost: `runtime:${string}`, terminal: string) {
  const sendRequest = vi.fn<RpcClient['sendRequest']>(async (method, _params, options) => {
    if (method === 'session.tabs.list' && options?.envelope?.executionHost === executionHost) {
      return makeTabsResponse(terminal)
    }
    return { id: 'err', ok: false, error: { code: 'not_found', message: 'missing' } }
  })
  return { ...fakeClient('connected', { sendRequest }), sendRequest }
}

describe('CodeRabbit round-6 mobile terminal focus invariants', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('preserves the only known route RPC budget when pending relays yield no alternate and shrinks when a usable alternate arrives', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(20_000)

    const origin = fakeClient('connected')
    const slowSuccessClient = fakeClient('connected', {
      sendRequest: async (method, _params, options) => {
        if (
          method === 'session.tabs.list' &&
          options?.envelope?.executionHost === 'runtime:env-a'
        ) {
          await new Promise((resolve) => setTimeout(resolve, 2_500))
          return makeTabsResponse('term_slow_ok')
        }
        return { id: 'err', ok: false, error: { code: 'not_found', message: 'missing' } }
      }
    })
    const emptyPendingRelay = createDeferred<MobileRelayHost[]>()
    const pool = makePool([{ hostId: 'desktop-a', client: slowSuccessClient.client }])
    const navigateFocus = vi.fn(() => Promise.resolve(true))

    const focusPromise = executeMobileClientFocusRequest({
      originHostId: 'host-origin',
      originClient: origin.client,
      requestTimeoutMs: 8_000,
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
              readAll: async () => [makeRelayHost('runtime:env-a', 'Build Box', 'inst-a')]
            },
            { hostId: 'desktop-b', readAll: () => emptyPendingRelay.promise }
          ],
          deadline
        })),
        clientsByHostId: new Map([['desktop-a', slowSuccessClient.client]])
      }),
      navigateToPlace: navigateFocus
    })

    await vi.advanceTimersByTimeAsync(4_500)
    emptyPendingRelay.resolve([])
    await vi.advanceTimersByTimeAsync(2_100)
    await expect(focusPromise).resolves.toBe(true)
    expect(navigateFocus).toHaveBeenCalledTimes(1)

    const linkEmptyRelay = createDeferred<MobileRelayHost[]>()
    const navigateLink = vi.fn(() => Promise.resolve(true))
    const linkPromise = executeMobileTerminalLink({
      link: { id: 601, reference: { environment: 'env-a', handle: 'term_slow_ok' }, origin: null },
      isCurrent: () => true,
      openTimeoutMs: 8_000,
      rpcClients: pool,
      collectCandidates: async (_clients, deadline) => ({
        directHosts: [],
        ...(await collectRelayedHostCandidates({
          relayClients: [
            {
              hostId: 'desktop-a',
              readAll: async () => [makeRelayHost('runtime:env-a', 'Build Box', 'inst-a')]
            },
            { hostId: 'desktop-b', readAll: () => linkEmptyRelay.promise }
          ],
          deadline
        })),
        clientsByHostId: new Map([['desktop-a', slowSuccessClient.client]])
      }),
      openTerminal: async (_client, _handle, isCurrent) => {
        await new Promise((resolve) => setTimeout(resolve, 2_500))
        return isCurrent()
          ? { worktreeId: 'wt-1', paneKey: 'tab-1:leaf-1' }
          : { failure: { reason: 'unreachable', surface: 'terminal', beforeEffects: true } }
      },
      navigateToPlace: navigateLink
    })
    await vi.advanceTimersByTimeAsync(4_500)
    linkEmptyRelay.resolve([])
    await vi.advanceTimersByTimeAsync(2_100)
    await expect(linkPromise).resolves.toEqual({ kind: 'navigated' })

    const hangingA = fakeClient('connected', { sendRequest: () => new Promise<never>(() => {}) })
    const workingB = makeScopedTabsClient('runtime:env-b', 'term_alt_wins')
    const lateAltRelay = createDeferred<MobileRelayHost[]>()
    const navAlt = vi.fn(() => Promise.resolve(true))
    const altPromise = executeMobileClientFocusRequest({
      originHostId: 'host-origin',
      originClient: origin.client,
      requestTimeoutMs: 8_000,
      target: {
        handle: 'term_alt_wins',
        worktreeId: 'wt-1',
        tabId: 'tab-1',
        leafId: 'leaf-1',
        environmentId: 'env-a'
      },
      rpcClients: makePool([
        { hostId: 'desktop-a', client: hangingA.client },
        { hostId: 'desktop-b', client: workingB.client }
      ]),
      collectCandidates: async (_clients, deadline) => ({
        directHosts: [],
        ...(await collectRelayedHostCandidates({
          relayClients: [
            {
              hostId: 'desktop-a',
              readAll: async () => [makeRelayHost('runtime:env-a', 'Build Box', 'inst-shared')]
            },
            { hostId: 'desktop-b', readAll: () => lateAltRelay.promise }
          ],
          deadline
        })),
        clientsByHostId: new Map([
          ['desktop-a', hangingA.client],
          ['desktop-b', workingB.client]
        ])
      }),
      navigateToPlace: navAlt
    })
    await vi.advanceTimersByTimeAsync(4_500)
    lateAltRelay.resolve([makeRelayHost('runtime:env-b', 'Build Box', 'inst-shared')])
    await vi.advanceTimersByTimeAsync(1_600)
    await expect(altPromise).resolves.toBe(true)
    expect(navAlt).toHaveBeenCalledWith(
      { hostId: 'desktop-b', executionHost: 'runtime:env-b' },
      'wt-1',
      'tab-1:leaf-1',
      NAV_OPTIONS
    )
  })

  it('keeps waiting for pending relay reads after an empty batch and exits promptly when exhausted', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(40_000)

    const origin = fakeClient('connected')
    const failingA = fakeClient('connected', {
      sendRequest: async () => {
        await new Promise((resolve) => setTimeout(resolve, 100))
        return { id: 'err', ok: false, error: { code: 'relay_unavailable', message: 'down' } }
      }
    })
    const workingB = makeScopedTabsClient('runtime:env-b', 'term_7200')
    const pool = makePool([
      { hostId: 'desktop-a', client: failingA.client },
      { hostId: 'desktop-b', client: workingB.client }
    ])

    const lateB = createDeferred<MobileRelayHost[]>()
    const navFocus = vi.fn(() => Promise.resolve(true))
    const focusPromise = executeMobileClientFocusRequest({
      originHostId: 'host-origin',
      originClient: origin.client,
      requestTimeoutMs: 8_000,
      target: {
        handle: 'term_7200',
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
            { hostId: 'desktop-b', readAll: () => lateB.promise }
          ],
          deadline
        })),
        clientsByHostId: new Map([
          ['desktop-a', failingA.client],
          ['desktop-b', workingB.client]
        ])
      }),
      navigateToPlace: navFocus
    })

    await vi.advanceTimersByTimeAsync(7_200)
    lateB.resolve([makeRelayHost('runtime:env-b', 'Build Box', 'inst-shared')])
    await expect(focusPromise).resolves.toBe(true)
    expect(navFocus).toHaveBeenCalledWith(
      { hostId: 'desktop-b', executionHost: 'runtime:env-b' },
      'wt-1',
      'tab-1:leaf-1',
      NAV_OPTIONS
    )

    const lateBLink = createDeferred<MobileRelayHost[]>()
    const navLink = vi.fn(() => Promise.resolve(true))
    const linkPromise = executeMobileTerminalLink({
      link: { id: 602, reference: { environment: 'env-a', handle: 'term_7200' }, origin: null },
      isCurrent: () => true,
      openTimeoutMs: 8_000,
      rpcClients: pool,
      collectCandidates: async (_clients, deadline) => ({
        directHosts: [],
        ...(await collectRelayedHostCandidates({
          relayClients: [
            {
              hostId: 'desktop-a',
              readAll: async () => [makeRelayHost('runtime:env-a', 'Build Box', 'inst-shared')]
            },
            { hostId: 'desktop-b', readAll: () => lateBLink.promise }
          ],
          deadline
        })),
        clientsByHostId: new Map([
          ['desktop-a', failingA.client],
          ['desktop-b', workingB.client]
        ])
      }),
      openTerminal: async (client) => {
        const res = await client.sendRequest('session.tabs.list', { worktree: 'id:wt-1' })
        return res.ok
          ? { worktreeId: 'wt-1', paneKey: 'tab-1:leaf-1' }
          : { failure: { reason: 'unreachable', surface: 'terminal', beforeEffects: true } }
      },
      navigateToPlace: navLink
    })
    await vi.advanceTimersByTimeAsync(7_200)
    lateBLink.resolve([makeRelayHost('runtime:env-b', 'Build Box', 'inst-shared')])
    await expect(linkPromise).resolves.toEqual({ kind: 'navigated' })

    const exhaustedB = createDeferred<MobileRelayHost[]>()
    const exhaustedStart = Date.now()
    const exhaustedPromise = executeMobileClientFocusRequest({
      originHostId: 'host-origin',
      originClient: origin.client,
      requestTimeoutMs: 8_000,
      target: {
        handle: 'term_none',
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
            { hostId: 'desktop-b', readAll: () => exhaustedB.promise }
          ],
          deadline
        })),
        clientsByHostId: new Map([['desktop-a', failingA.client]])
      }),
      navigateToPlace: vi.fn()
    })
    await vi.advanceTimersByTimeAsync(4_200)
    exhaustedB.resolve([])
    await expect(exhaustedPromise).resolves.toBe(false)
    expect(Date.now() - exhaustedStart).toBeLessThan(5_000)
  })

  it('interrupts an offline exact-match connection wait when late relay discovery resolves an alternate while keeping the connected fast path', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(60_000)

    const origin = fakeClient('connected')
    const offlineDirect = fakeClient('disconnected')
    const connectedRelay = makeScopedTabsClient('runtime:env-relay', 'term_offline_rescue')
    const pool = makePool([
      { hostId: 'host-direct', client: offlineDirect.client },
      { hostId: 'desktop-relay', client: connectedRelay.client }
    ])

    const linkRelayDeferred = createDeferred<MobileRelayHost[]>()
    const navLink = vi.fn(() => Promise.resolve(true))
    const linkPromise = executeMobileTerminalLink({
      link: {
        id: 603,
        reference: { environment: 'inst-shared', handle: 'term_offline_rescue' },
        origin: null
      },
      isCurrent: () => true,
      openTimeoutMs: 4_000,
      rpcClients: pool,
      collectCandidates: async (_clients, deadline) => ({
        directHosts: [
          {
            hostId: 'host-direct',
            name: 'Build Box',
            runtimeId: 'rt-direct',
            installationId: 'inst-shared',
            hasLiveStatus: false
          }
        ],
        ...(await collectRelayedHostCandidates({
          relayClients: [{ hostId: 'desktop-relay', readAll: () => linkRelayDeferred.promise }],
          deadline
        })),
        clientsByHostId: new Map([['desktop-relay', connectedRelay.client]])
      }),
      openTerminal: async () => ({ worktreeId: 'wt-1', paneKey: 'tab-1:leaf-1' }),
      navigateToPlace: navLink
    })
    await vi.advanceTimersByTimeAsync(2_200)
    linkRelayDeferred.resolve([makeRelayHost('runtime:env-relay', 'Build Box', 'inst-shared')])
    await expect(linkPromise).resolves.toEqual({ kind: 'navigated' })
    expect(navLink).toHaveBeenCalledWith(
      { hostId: 'desktop-relay', executionHost: 'runtime:env-relay' },
      'wt-1',
      'tab-1:leaf-1',
      NAV_OPTIONS
    )

    const focusRelayDeferred = createDeferred<MobileRelayHost[]>()
    const navFocus = vi.fn(() => Promise.resolve(true))
    const focusPromise = executeMobileClientFocusRequest({
      originHostId: 'host-origin',
      originClient: origin.client,
      requestTimeoutMs: 4_000,
      target: {
        handle: 'term_offline_rescue',
        worktreeId: 'wt-1',
        tabId: 'tab-1',
        leafId: 'leaf-1',
        environmentId: 'inst-shared'
      },
      rpcClients: pool,
      collectCandidates: async (_clients, deadline) => ({
        directHosts: [
          {
            hostId: 'host-direct',
            name: 'Build Box',
            runtimeId: 'rt-direct',
            installationId: 'inst-shared',
            hasLiveStatus: false
          }
        ],
        ...(await collectRelayedHostCandidates({
          relayClients: [{ hostId: 'desktop-relay', readAll: () => focusRelayDeferred.promise }],
          deadline
        })),
        clientsByHostId: new Map([['desktop-relay', connectedRelay.client]])
      }),
      navigateToPlace: navFocus
    })
    await vi.advanceTimersByTimeAsync(2_200)
    focusRelayDeferred.resolve([makeRelayHost('runtime:env-relay', 'Build Box', 'inst-shared')])
    await expect(focusPromise).resolves.toBe(true)
    expect(navFocus).toHaveBeenCalledWith(
      { hostId: 'desktop-relay', executionHost: 'runtime:env-relay' },
      'wt-1',
      'tab-1:leaf-1',
      NAV_OPTIONS
    )

    const fastDirect = fakeClient('disconnected')
    const fastPool = makePool([{ hostId: 'host-direct', client: fastDirect.client }])
    const unresolvedRelay = createDeferred<MobileRelayHost[]>()
    const navFast = vi.fn(() => Promise.resolve(true))
    const fastPromise = executeMobileTerminalLink({
      link: {
        id: 604,
        reference: { environment: 'inst-shared', handle: 'term_fast' },
        origin: null
      },
      isCurrent: () => true,
      openTimeoutMs: 4_000,
      rpcClients: fastPool,
      collectCandidates: async (_clients, deadline) => ({
        directHosts: [
          {
            hostId: 'host-direct',
            name: 'Build Box',
            runtimeId: 'rt-direct',
            installationId: 'inst-shared',
            hasLiveStatus: false
          }
        ],
        ...(await collectRelayedHostCandidates({
          relayClients: [{ hostId: 'desktop-relay', readAll: () => unresolvedRelay.promise }],
          deadline
        })),
        clientsByHostId: new Map()
      }),
      openTerminal: async () => ({ worktreeId: 'wt-fast', paneKey: 'tab-f:leaf-f' }),
      navigateToPlace: navFast
    })
    await vi.advanceTimersByTimeAsync(2_100)
    fastDirect.setState('connected')
    fastPool.emitHostState('host-direct', 'connected')
    await expect(fastPromise).resolves.toEqual({ kind: 'navigated' })
    expect(navFast).toHaveBeenCalledWith(
      { hostId: 'host-direct' },
      'wt-fast',
      'tab-f:leaf-f',
      NAV_OPTIONS
    )
    unresolvedRelay.resolve([])
  })

  it('awaits terminal-link navigation outcome and reports navigated, unavailable, or stale', async () => {
    const origin = fakeClient('connected')
    const pool = makePool([{ hostId: 'host-origin', client: origin.client }])
    const baseArgs = {
      link: {
        id: 605,
        reference: { environment: null, handle: 'term_1' },
        origin: { hostId: 'host-origin' }
      },
      rpcClients: pool,
      collectCandidates: async () => ({
        directHosts: [],
        relayedHosts: [],
        clientsByHostId: new Map()
      }),
      openTerminal: async () => ({ worktreeId: 'wt-1', paneKey: 'tab-1:leaf-1' })
    }

    await expect(
      executeMobileTerminalLink({
        ...baseArgs,
        isCurrent: () => true,
        navigateToPlace: () => Promise.resolve(true)
      })
    ).resolves.toEqual({ kind: 'navigated' })

    await expect(
      executeMobileTerminalLink({
        ...baseArgs,
        isCurrent: () => true,
        navigateToPlace: () => Promise.resolve(false)
      })
    ).resolves.toEqual({ kind: 'unavailable' })

    let current = true
    const navDeferred = createDeferred<boolean>()
    const stalePromise = executeMobileTerminalLink({
      ...baseArgs,
      isCurrent: () => current,
      navigateToPlace: () => navDeferred.promise
    })
    await Promise.resolve()
    current = false
    navDeferred.resolve(false)
    await expect(stalePromise).resolves.toEqual({ kind: 'stale' })
  })

  it('gates direct identity probe persistence on epoch and currency and re-reads host status after reconnect during focus collection', async () => {
    const replyDeferred = createDeferred<{
      id: string
      ok: true
      result: {
        machineName: string
        hostPlatform: string
        runtimeId: string
        hostDescriptor: { installationId: string }
      }
    }>()
    const clientA = fakeClient('connected', {
      lastConnectedAt: 100,
      generation: 1,
      sendRequest: () => replyDeferred.promise
    })
    const recordStatus = vi.fn()
    const epochChangedProbe = probeAndRecordDirectHostIdentity(
      'host-a',
      clientA.client,
      Date.now() + 5_000,
      () => true,
      recordStatus
    )
    clientA.setEpoch(200, 2)
    replyDeferred.resolve({
      id: 'st-1',
      ok: true,
      result: {
        machineName: 'box',
        hostPlatform: 'linux',
        runtimeId: 'rt-stale',
        hostDescriptor: { installationId: 'inst-1' }
      }
    })
    await expect(epochChangedProbe).resolves.toBeNull()
    expect(recordStatus).not.toHaveBeenCalled()

    const replyDeferred2 = createDeferred<{
      id: string
      ok: true
      result: {
        machineName: string
        hostPlatform: string
        runtimeId: string
        hostDescriptor: { installationId: string }
      }
    }>()
    const clientB = fakeClient('connected', {
      lastConnectedAt: 300,
      generation: 1,
      sendRequest: () => replyDeferred2.promise
    })
    let stillCurrent = true
    const staleProbe = probeAndRecordDirectHostIdentity(
      'host-b',
      clientB.client,
      Date.now() + 5_000,
      () => stillCurrent,
      recordStatus
    )
    stillCurrent = false
    replyDeferred2.resolve({
      id: 'st-2',
      ok: true,
      result: {
        machineName: 'box-b',
        hostPlatform: 'linux',
        runtimeId: 'rt-b',
        hostDescriptor: { installationId: 'inst-b' }
      }
    })
    await staleProbe
    expect(recordStatus).not.toHaveBeenCalled()

    const acceptedClient = fakeClient('connected', {
      lastConnectedAt: 400,
      generation: 1,
      sendRequest: async () => ({
        id: 'st-3',
        ok: true,
        result: {
          machineName: 'box-ok',
          hostPlatform: 'linux',
          runtimeId: 'rt-ok',
          hostDescriptor: { installationId: 'inst-ok' }
        }
      })
    })
    const accepted = await probeAndRecordDirectHostIdentity(
      'host-ok',
      acceptedClient.client,
      Date.now() + 5_000,
      () => true,
      recordStatus
    )
    expect(accepted).toEqual({
      runtimeId: 'rt-ok',
      installationId: 'inst-ok',
      machineName: 'box-ok'
    })
    expect(recordStatus).toHaveBeenCalledTimes(1)

    const origin = fakeClient('connected')
    const directHost = fakeClient('connected', { lastConnectedAt: 500, generation: 1 })
    const oldEpoch = directConnectionEpoch(directHost.client)
    const probeIdentity = vi.fn(async () => ({
      runtimeId: 'rt-new',
      installationId: 'inst-build',
      machineName: 'build-box'
    }))
    const navReconnected = vi.fn(() => Promise.resolve(true))
    const reconnectedOk = await executeMobileClientFocusRequest({
      originHostId: 'host-origin',
      originClient: origin.client,
      requestTimeoutMs: 500,
      target: {
        handle: 'term_reconnected',
        worktreeId: 'wt-1',
        tabId: 'tab-1',
        leafId: 'leaf-1',
        targetRuntimeId: 'rt-new',
        environmentId: 'inst-build'
      },
      rpcClients: makePool([{ hostId: 'host-direct', client: directHost.client }]),
      collectCandidates: async () => {
        directHost.setEpoch(600, 2)
        return {
          directHosts: [
            {
              hostId: 'host-direct',
              name: 'Build Box',
              runtimeId: 'rt-old',
              installationId: 'inst-build',
              hasLiveStatus: true,
              liveStatusEpoch: oldEpoch
            }
          ],
          relayedHosts: [],
          clientsByHostId: new Map([['host-direct', directHost.client]])
        }
      },
      probeHostIdentity: probeIdentity,
      navigateToPlace: navReconnected
    })
    expect(reconnectedOk).toBe(true)
    expect(probeIdentity).toHaveBeenCalledTimes(1)
    expect(navReconnected).toHaveBeenCalledWith(
      { hostId: 'host-direct' },
      'wt-1',
      'tab-1:leaf-1',
      NAV_OPTIONS
    )

    probeIdentity.mockClear()
    const currentEpoch = directConnectionEpoch(directHost.client)
    const navSkipped = vi.fn(() => Promise.resolve(true))
    const skippedConflict = await executeMobileClientFocusRequest({
      originHostId: 'host-origin',
      originClient: origin.client,
      requestTimeoutMs: 500,
      target: {
        handle: 'term_conflict',
        worktreeId: 'wt-1',
        tabId: 'tab-1',
        leafId: 'leaf-1',
        targetRuntimeId: 'rt-other',
        environmentId: 'inst-build'
      },
      rpcClients: makePool([{ hostId: 'host-direct', client: directHost.client }]),
      collectCandidates: async () => ({
        directHosts: [
          {
            hostId: 'host-direct',
            name: 'Build Box',
            runtimeId: 'rt-new',
            installationId: 'inst-build',
            hasLiveStatus: true,
            liveStatusEpoch: currentEpoch
          }
        ],
        relayedHosts: [],
        clientsByHostId: new Map([['host-direct', directHost.client]])
      }),
      probeHostIdentity: probeIdentity,
      navigateToPlace: navSkipped
    })
    expect(skippedConflict).toBe(false)
    expect(probeIdentity).not.toHaveBeenCalled()
    expect(navSkipped).not.toHaveBeenCalled()
  })
})
