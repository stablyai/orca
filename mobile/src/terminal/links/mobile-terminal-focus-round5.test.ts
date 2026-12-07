import { describe, expect, it, vi } from 'vitest'
import type { MobileRelayHost } from '../../../../src/shared/remote-runtime/relay/mobile-relay-hosts-contract'
import {
  coordinateHostStackNavigation,
  HOST_SESSION_ROUTE,
  type HostStackNavigationState,
  type HostStackRootNavigation,
  type HostStackRouter,
  type HostStackRouteTarget
} from '../../navigation/host-stack-navigation'
import { directConnectionEpoch } from '../../query/host-status-query'
import type { ConnectionState } from '../../transport/connection/connection-state'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { discoverUnprobedDirectHostIdentities } from './mobile-terminal-focus-discovery'
import {
  buildDirectHostCandidate,
  collectRelayedHostCandidates,
  executeMobileClientFocusRequest,
  executeMobileTerminalLink,
  resolvePaneKeyFromFocusTabs
} from './mobile-terminal-focus-execution'
import { resolveMobileTerminalEnvironmentTargets } from './mobile-terminal-link-target'

function fakeClient(
  initialState: ConnectionState,
  options?: {
    sendRequest?: RpcClient['sendRequest']
    lastConnectedAt?: number | null
    generation?: number
  }
): {
  client: RpcClient
  setState: (next: ConnectionState) => void
  setEpoch: (lastConnectedAt: number | null, generation?: number) => void
} {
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
    setState: (next) => {
      state = next
    },
    setEpoch: (nextConnectedAt, nextGen) => {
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
  return {
    acquire: vi.fn(
      acquire ??
        ((hostId: string) => entries.find((entry) => entry.hostId === hostId)?.client ?? null)
    ),
    release: vi.fn(),
    getAllClients: () => [...entries],
    subscribeAllHosts: () => () => {},
    subscribeHostState: () => () => {}
  }
}

function makeRelayHost(
  hostId: `runtime:${string}`,
  label: string,
  installationId: string
): MobileRelayHost {
  return { hostId, label, health: 'available', relay: 'ready', installationId }
}

function makeTabsResponse(tabs: unknown[]) {
  return { id: 'tabs-ok', ok: true as const, result: { tabs } }
}

function makeScopedTabsClient(executionHost: `runtime:${string}`, terminal: string | null) {
  const sendRequest = vi.fn<RpcClient['sendRequest']>(async (method, _params, options) => {
    if (method === 'session.tabs.list' && options?.envelope?.executionHost === executionHost) {
      return makeTabsResponse([
        { type: 'terminal', id: 'tab-1', parentTabId: 'tab-1', leafId: 'leaf-1', terminal }
      ])
    }
    return { id: 'err', ok: false, error: { code: 'not_found', message: 'missing' } }
  })
  return { ...fakeClient('connected', { sendRequest }), sendRequest }
}

function makeSessionTarget(
  hostId: string,
  worktreeId: string,
  paneKey: string
): HostStackRouteTarget {
  return {
    name: HOST_SESSION_ROUTE,
    params: { hostId, worktreeId, paneKey }
  }
}

function makeFakeNavigation(initialState: HostStackNavigationState) {
  let state = initialState
  const listeners = new Set<() => void>()
  const dispatch = vi.fn()
  const navigation: HostStackRootNavigation = {
    addListener: (_event, listener) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    dispatch,
    getState: () => state
  }
  const router: HostStackRouter = {
    push: vi.fn(),
    replace: vi.fn()
  }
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

describe('CodeRabbit round-5 mobile terminal focus invariants', () => {
  it('verifies runtime identity on the acquired direct connection before using the direct leaf shortcut', async () => {
    const origin = fakeClient('connected', { lastConnectedAt: 100 })
    const restartedDirect = fakeClient('disconnected')
    const navigateToPlace = vi.fn()
    const probeHostIdentity = vi.fn(async () => ({
      runtimeId: 'rt-new-after-restart',
      installationId: 'inst-build',
      machineName: 'build-box'
    }))

    // Idle pairing matches targetRuntimeId via retained ID, then connects to a restarted server.
    const rejectedRestart = await executeMobileClientFocusRequest({
      originHostId: 'host-origin',
      originClient: origin.client,
      requestTimeoutMs: 300,
      target: {
        handle: 'term_old',
        worktreeId: 'wt-1',
        tabId: 'tab-1',
        leafId: 'leaf-1',
        targetRuntimeId: 'rt-old'
      },
      rpcClients: makePool([], () => {
        restartedDirect.setState('connected')
        restartedDirect.setEpoch(200, 1)
        return restartedDirect.client
      }),
      collectCandidates: async () => ({
        directHosts: [
          {
            hostId: 'host-direct',
            name: 'Build',
            runtimeId: 'rt-old',
            installationId: 'inst-build',
            hasLiveStatus: false
          }
        ],
        relayedHosts: [],
        clientsByHostId: new Map()
      }),
      probeHostIdentity,
      navigateToPlace
    })
    expect(rejectedRestart).toBe(false)
    expect(probeHostIdentity).toHaveBeenCalledWith(
      'host-direct',
      restartedDirect.client,
      expect.any(Number)
    )
    expect(navigateToPlace).not.toHaveBeenCalled()

    // Unverified direct connection (probe fails) must not take the direct leaf shortcut.
    const rejectedUnverified = await executeMobileClientFocusRequest({
      originHostId: 'host-origin',
      originClient: origin.client,
      requestTimeoutMs: 300,
      target: {
        handle: 'term_old',
        worktreeId: 'wt-1',
        tabId: 'tab-1',
        leafId: 'leaf-1',
        targetRuntimeId: 'rt-old'
      },
      rpcClients: makePool([{ hostId: 'host-direct', client: restartedDirect.client }]),
      collectCandidates: async () => ({
        directHosts: [
          {
            hostId: 'host-direct',
            name: 'Build',
            runtimeId: 'rt-old',
            installationId: 'inst-build',
            hasLiveStatus: false
          }
        ],
        relayedHosts: [],
        clientsByHostId: new Map()
      }),
      probeHostIdentity: async () => null,
      navigateToPlace
    })
    expect(rejectedUnverified).toBe(false)
    expect(navigateToPlace).not.toHaveBeenCalled()

    // Stale live status from a prior epoch triggers re-verification; matching current epoch reuses live status.
    const epochClient = fakeClient('connected', { lastConnectedAt: 500, generation: 1 })
    const oldEpoch = directConnectionEpoch(epochClient.client)
    probeHostIdentity.mockClear()
    const reconnectedResult = await executeMobileClientFocusRequest({
      originHostId: 'host-origin',
      originClient: origin.client,
      requestTimeoutMs: 300,
      target: {
        handle: 'term_live',
        worktreeId: 'wt-1',
        tabId: 'tab-1',
        leafId: 'leaf-1',
        targetRuntimeId: 'rt-old'
      },
      rpcClients: makePool([{ hostId: 'host-direct', client: epochClient.client }]),
      collectCandidates: async () => {
        // Simulate reconnect to a new epoch after collection captured old live status.
        epochClient.setEpoch(600, 2)
        return {
          directHosts: [
            {
              hostId: 'host-direct',
              name: 'Build',
              runtimeId: 'rt-old',
              installationId: 'inst-build',
              hasLiveStatus: true,
              liveStatusEpoch: oldEpoch
            }
          ],
          relayedHosts: [],
          clientsByHostId: new Map([['host-direct', epochClient.client]])
        }
      },
      probeHostIdentity,
      navigateToPlace
    })
    expect(reconnectedResult).toBe(false)
    expect(probeHostIdentity).toHaveBeenCalledTimes(1)

    probeHostIdentity.mockClear()
    const currentEpoch = directConnectionEpoch(epochClient.client)
    const sameEpochResult = await executeMobileClientFocusRequest({
      originHostId: 'host-origin',
      originClient: origin.client,
      requestTimeoutMs: 300,
      target: {
        handle: 'term_live',
        worktreeId: 'wt-1',
        tabId: 'tab-1',
        leafId: 'leaf-1',
        targetRuntimeId: 'rt-current'
      },
      rpcClients: makePool([{ hostId: 'host-direct', client: epochClient.client }]),
      collectCandidates: async () => ({
        directHosts: [
          {
            hostId: 'host-direct',
            name: 'Build',
            runtimeId: 'rt-current',
            installationId: 'inst-build',
            hasLiveStatus: true,
            liveStatusEpoch: currentEpoch
          }
        ],
        relayedHosts: [],
        clientsByHostId: new Map([['host-direct', epochClient.client]])
      }),
      probeHostIdentity,
      navigateToPlace
    })
    expect(sameEpochResult).toBe(true)
    expect(probeHostIdentity).not.toHaveBeenCalled()
    expect(navigateToPlace).toHaveBeenCalledWith({ hostId: 'host-direct' }, 'wt-1', 'tab-1:leaf-1')
  })

  it('rejects pending-handle panes when a terminal handle is supplied while keeping coordinate fallback when omitted', async () => {
    const pendingTabs = [
      { type: 'terminal', id: 'tab-1', parentTabId: 'tab-1', leafId: 'leaf-1', terminal: null }
    ]
    expect(
      resolvePaneKeyFromFocusTabs(pendingTabs, {
        handle: 'term_exited',
        tabId: 'tab-1',
        leafId: 'leaf-1'
      })
    ).toBeUndefined()
    expect(
      resolvePaneKeyFromFocusTabs(pendingTabs, {
        handle: '',
        tabId: 'tab-1',
        leafId: 'leaf-1'
      })
    ).toBe('tab-1:leaf-1')
    expect(
      resolvePaneKeyFromFocusTabs(pendingTabs, {
        tabId: 'tab-1'
      })
    ).toBe('tab-1:leaf-1')

    const origin = fakeClient('connected')
    const exitedRelay = makeScopedTabsClient('runtime:env-a', null)
    const navigateToPlace = vi.fn()
    const navigated = await executeMobileClientFocusRequest({
      originHostId: 'host-origin',
      originClient: origin.client,
      requestTimeoutMs: 200,
      target: {
        handle: 'term_exited',
        worktreeId: 'wt-1',
        tabId: 'tab-1',
        leafId: 'leaf-1',
        environmentId: 'env-a'
      },
      rpcClients: makePool([{ hostId: 'desktop-a', client: exitedRelay.client }]),
      collectCandidates: async () => ({
        directHosts: [],
        relayedHosts: [
          {
            pairedHostId: 'desktop-a',
            executionHost: 'runtime:env-a',
            name: 'Build',
            installationId: 'inst-a'
          }
        ],
        clientsByHostId: new Map([['desktop-a', exitedRelay.client]])
      }),
      navigateToPlace
    })
    expect(navigated).toBe(false)
    expect(navigateToPlace).not.toHaveBeenCalled()
  })

  it('preserves saved installationId when live status or probe omits it without leaking saved runtimeId', async () => {
    const built = buildDirectHostCandidate({
      hostId: 'host-build',
      name: 'Build Box',
      liveStatus: {
        machineName: 'build-machine',
        hostPlatform: 'linux'
      },
      recorded: {
        runtimeId: 'rt-stale',
        installationId: 'inst-recorded'
      },
      profile: {
        lastKnownRuntimeId: 'rt-profile-stale',
        lastKnownInstallationId: 'inst-profile'
      }
    })
    expect(built).toMatchObject({
      hostId: 'host-build',
      runtimeId: null,
      installationId: 'inst-recorded',
      hasLiveStatus: true
    })

    const directClient = fakeClient('connected', { lastConnectedAt: 300 })
    const discovered = await discoverUnprobedDirectHostIdentities({
      directHosts: [
        {
          hostId: 'host-build',
          name: 'Build Box',
          runtimeId: 'rt-stale',
          installationId: 'inst-saved',
          hasLiveStatus: false
        }
      ],
      clientsByHostId: new Map([['host-build', directClient.client]]),
      rpcClients: makePool([{ hostId: 'host-build', client: directClient.client }]),
      isCurrent: () => true,
      deadline: Date.now() + 500,
      probeHostIdentity: async () => ({
        runtimeId: 'rt-live',
        installationId: null,
        machineName: 'build-machine'
      })
    })
    expect(discovered.directHosts[0]).toMatchObject({
      runtimeId: 'rt-live',
      installationId: 'inst-saved',
      hasLiveStatus: true
    })

    // Direct candidate still reconciles with its relayed twin via the preserved installationId.
    expect(
      resolveMobileTerminalEnvironmentTargets(
        { environment: 'Build Box', handle: 'term_1' },
        null,
        discovered.directHosts,
        [
          {
            pairedHostId: 'desktop-a',
            executionHost: 'runtime:env-build',
            name: 'Build Box',
            installationId: 'inst-saved'
          }
        ]
      )
    ).toEqual({
      kind: 'targets',
      targets: [
        { hostId: 'host-build' },
        { hostId: 'desktop-a', executionHost: 'runtime:env-build' }
      ]
    })
  })

  it('reports focus success only when the navigation coordinator applies the target and false when superseded or cancelled', async () => {
    const fakeNav = makeFakeNavigation({
      key: 'root',
      index: 0,
      routes: [{ key: 'home-1', name: 'index' }]
    })

    // First navigation starts mounting host-b; a second navigation supersedes it before commit.
    const first = coordinateHostStackNavigation(
      null,
      fakeNav.navigation,
      fakeNav.router,
      'host-b',
      makeSessionTarget('host-b', 'wt-1', 'tab-1:leaf-1'),
      true
    )
    const second = coordinateHostStackNavigation(
      first,
      fakeNav.navigation,
      fakeNav.router,
      'host-b',
      makeSessionTarget('host-b', 'wt-2', 'tab-2:leaf-2'),
      true
    )
    await expect(first.outcome).resolves.toBe(false)

    // Host stack commits -> second target is applied and resolves true.
    fakeNav.emitState({
      key: 'root',
      index: 1,
      routes: [
        { key: 'home-1', name: 'index' },
        {
          key: 'h-1',
          name: 'h',
          state: {
            key: 'host-stack-b',
            index: 0,
            routes: [{ key: 'host-index-b', name: '[hostId]/index', params: { hostId: 'host-b' } }]
          }
        }
      ]
    })
    await expect(second.outcome).resolves.toBe(true)

    // Cancelling a pending mount resolves its outcome to false.
    const fakeNavCancel = makeFakeNavigation({
      key: 'root',
      index: 0,
      routes: [{ key: 'home-1', name: 'index' }]
    })
    const third = coordinateHostStackNavigation(
      null,
      fakeNavCancel.navigation,
      fakeNavCancel.router,
      'host-c',
      makeSessionTarget('host-c', 'wt-3', 'tab-3:leaf-3'),
      true
    )
    third.controller.cancel()
    await expect(third.outcome).resolves.toBe(false)

    // executeMobileClientFocusRequest propagates superseded/cancelled coordinator outcome as false.
    const origin = fakeClient('connected')
    const supersededNav = await executeMobileClientFocusRequest({
      originHostId: 'host-origin',
      originClient: origin.client,
      requestTimeoutMs: 200,
      target: { handle: 'term_1', worktreeId: 'wt-1', tabId: 'tab-1', leafId: 'leaf-1' },
      rpcClients: makePool([{ hostId: 'host-origin', client: origin.client }]),
      collectCandidates: async () => ({
        directHosts: [],
        relayedHosts: [],
        clientsByHostId: new Map()
      }),
      navigateToPlace: () => Promise.resolve(false)
    })
    expect(supersededNav).toBe(false)

    const appliedNav = await executeMobileClientFocusRequest({
      originHostId: 'host-origin',
      originClient: origin.client,
      requestTimeoutMs: 200,
      target: { handle: 'term_1', worktreeId: 'wt-1', tabId: 'tab-1', leafId: 'leaf-1' },
      rpcClients: makePool([{ hostId: 'host-origin', client: origin.client }]),
      collectCandidates: async () => ({
        directHosts: [],
        relayedHosts: [],
        clientsByHostId: new Map()
      }),
      navigateToPlace: () => Promise.resolve(true)
    })
    expect(appliedNav).toBe(true)
  })

  it('recovers via late relay routes when an exact-ID route fails in both terminal links and client focus', async () => {
    const origin = fakeClient('connected')
    const failingDesktopA = fakeClient('connected', {
      sendRequest: async () => ({
        id: 'err',
        ok: false,
        error: { code: 'relay_unavailable', message: 'desktop A relay down' }
      })
    })
    const workingDesktopB = makeScopedTabsClient('runtime:env-b', 'term_late')
    const pool = makePool([
      { hostId: 'desktop-a', client: failingDesktopA.client },
      { hostId: 'desktop-b', client: workingDesktopB.client }
    ])
    const collectWithLateB = async (
      _clients: readonly { hostId: string; client: RpcClient }[],
      deadline?: number
    ) => ({
      directHosts: [],
      ...(await collectRelayedHostCandidates({
        relayClients: [
          {
            hostId: 'desktop-a',
            readAll: async () => [makeRelayHost('runtime:env-a', 'Build Box', 'inst-build')]
          },
          {
            hostId: 'desktop-b',
            readAll: async () => {
              // Finishes just past the 50% initial discovery cutoff.
              await new Promise((resolve) => setTimeout(resolve, 145))
              return [makeRelayHost('runtime:env-b', 'Build Box', 'inst-build')]
            }
          }
        ],
        deadline
      })),
      clientsByHostId: new Map([
        ['desktop-a', failingDesktopA.client],
        ['desktop-b', workingDesktopB.client]
      ])
    })

    // Fast path: when Desktop A succeeds on an exact-ID link, navigate immediately without waiting for slow Desktop B.
    let slowBFinished = false
    const navigateFast = vi.fn()
    const fastResult = await executeMobileTerminalLink({
      link: { id: 89, reference: { environment: 'env-a', handle: 'term_fast' }, origin: null },
      isCurrent: () => true,
      openTimeoutMs: 260,
      rpcClients: pool,
      collectCandidates: async (_clients, deadline) => ({
        directHosts: [],
        ...(await collectRelayedHostCandidates({
          relayClients: [
            {
              hostId: 'desktop-a',
              readAll: async () => [makeRelayHost('runtime:env-a', 'Build Box', 'inst-build')]
            },
            {
              hostId: 'desktop-b',
              readAll: async () => {
                await new Promise((resolve) => setTimeout(resolve, 200))
                slowBFinished = true
                return [makeRelayHost('runtime:env-b', 'Build Box', 'inst-build')]
              }
            }
          ],
          deadline
        })),
        clientsByHostId: new Map([
          ['desktop-a', failingDesktopA.client],
          ['desktop-b', workingDesktopB.client]
        ])
      }),
      openTerminal: async () => ({ worktreeId: 'wt-1', paneKey: 'tab-1:leaf-1' }),
      navigateToPlace: navigateFast
    })
    expect(fastResult).toEqual({ kind: 'navigated' })
    expect(slowBFinished).toBe(false)
    expect(navigateFast).toHaveBeenCalledWith(
      { hostId: 'desktop-a', executionHost: 'runtime:env-a' },
      'wt-1',
      'tab-1:leaf-1'
    )

    // Terminal link: exact-ID match tries Desktop A first; when A fails, late Desktop B route succeeds.
    const navigateLink = vi.fn()
    const openCalls: string[] = []
    const linkResult = await executeMobileTerminalLink({
      link: { id: 90, reference: { environment: 'env-a', handle: 'term_late' }, origin: null },
      isCurrent: () => true,
      openTimeoutMs: 260,
      rpcClients: pool,
      collectCandidates: collectWithLateB,
      openTerminal: async (client) => {
        const res = await client.sendRequest('session.tabs.list', { worktree: 'id:wt-1' })
        openCalls.push(res.ok ? 'desktop-b' : 'desktop-a')
        return res.ok ? { worktreeId: 'wt-1', paneKey: 'tab-1:leaf-1' } : { failure: 'unavailable' }
      },
      navigateToPlace: navigateLink
    })
    expect(linkResult).toEqual({ kind: 'navigated' })
    expect(openCalls).toEqual(['desktop-a', 'desktop-b'])
    expect(navigateLink).toHaveBeenCalledWith(
      { hostId: 'desktop-b', executionHost: 'runtime:env-b' },
      'wt-1',
      'tab-1:leaf-1'
    )

    // Client focus: exact-ID match tries Desktop A first; when A fails, late Desktop B route succeeds.
    const navigateFocus = vi.fn(() => Promise.resolve(true))
    const focusNavigated = await executeMobileClientFocusRequest({
      originHostId: 'host-origin',
      originClient: origin.client,
      requestTimeoutMs: 260,
      target: {
        handle: 'term_late',
        worktreeId: 'wt-1',
        tabId: 'tab-1',
        leafId: 'leaf-1',
        environmentId: 'env-a'
      },
      rpcClients: pool,
      collectCandidates: collectWithLateB,
      navigateToPlace: navigateFocus
    })
    expect(focusNavigated).toBe(true)
    expect(navigateFocus).toHaveBeenCalledWith(
      { hostId: 'desktop-b', executionHost: 'runtime:env-b' },
      'wt-1',
      'tab-1:leaf-1'
    )
  })
})
