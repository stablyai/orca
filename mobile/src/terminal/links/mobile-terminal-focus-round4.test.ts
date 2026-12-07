import { describe, expect, it, vi } from 'vitest'
import type { MobileRelayHost } from '../../../../src/shared/remote-runtime/relay/mobile-relay-hosts-contract'
import { withReportedDescriptor } from '../../host-catalog/host-name-identity'
import { StoredHostProfileSchema } from '../../host-catalog/host-profile'
import {
  recordHostDescriptorFromStatus,
  reportedDescriptorFromStatus
} from '../../host-descriptors/host-descriptor-recorder'
import {
  forgetHostDescriptor,
  readHostDescriptor
} from '../../host-descriptors/host-descriptor-store'
import type { ConnectionState } from '../../transport/connection/connection-state'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import {
  buildDirectHostCandidate,
  collectRelayedHostCandidates,
  computeRouteRpcDeadline,
  executeMobileClientFocusRequest,
  executeMobileTerminalLink
} from './mobile-terminal-focus-execution'
import { resolveMobileTerminalEnvironmentTargets } from './mobile-terminal-link-target'

function fakeClient(
  initialState: ConnectionState,
  sendRequest?: RpcClient['sendRequest']
): { client: RpcClient; setState: (next: ConnectionState) => void } {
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
    setState: (next) => {
      state = next
    }
  }
}

function makePool(
  entries: readonly { hostId: string; client: RpcClient }[],
  acquire?: (hostId: string) => RpcClient | null
) {
  return {
    acquire: vi.fn(
      acquire ?? ((hostId: string) => entries.find((e) => e.hostId === hostId)?.client ?? null)
    ),
    release: vi.fn(),
    getAllClients: () => [...entries],
    subscribeAllHosts: () => () => {},
    subscribeHostState: () => () => {}
  }
}

function makeTabsResponse(tabs: unknown[]) {
  return { id: 'tabs-ok', ok: true as const, result: { tabs } }
}

function makeRelayHost(
  hostId: `runtime:${string}`,
  label: string,
  installationId: string
): MobileRelayHost {
  return { hostId, label, health: 'available', relay: 'ready', installationId }
}

function makeScopedTabsClient(executionHost: `runtime:${string}`, terminal: string) {
  const sendRequest = vi.fn<RpcClient['sendRequest']>(async (method, _params, options) => {
    if (method === 'session.tabs.list' && options?.envelope?.executionHost === executionHost) {
      return makeTabsResponse([
        { type: 'terminal', id: 'tab-1', parentTabId: 'tab-1', leafId: 'leaf-1', terminal }
      ])
    }
    return { id: 'err', ok: false, error: { code: 'not_found', message: 'missing' } }
  })
  return { ...fakeClient('connected', sendRequest), sendRequest }
}

describe('CodeRabbit round-4 mobile terminal focus and host descriptor invariants', () => {
  it('runs identity discovery when targetRuntimeId falls through to name and never navigates to a conflicting runtime ID', async () => {
    const origin = fakeClient('connected')
    const hostA = fakeClient('connected')
    const hostB = fakeClient('connected')
    const navigateToPlace = vi.fn()
    const probeHostIdentity = vi.fn(async (hostId: string) =>
      hostId === 'host-a'
        ? { runtimeId: 'rt-a', installationId: 'inst-a', machineName: 'ci-box' }
        : { runtimeId: 'rt-b', installationId: 'inst-b', machineName: 'build-box' }
    )
    const target = {
      handle: 'term_a',
      worktreeId: 'wt-a',
      tabId: 'tab-a',
      leafId: 'leaf-a',
      targetRuntimeId: 'rt-a',
      environmentName: 'Build'
    }

    // Server A is listed as CI without a retained runtimeId; server B is named Build.
    const navigatedToA = await executeMobileClientFocusRequest({
      originHostId: 'host-origin',
      originClient: origin.client,
      requestTimeoutMs: 400,
      target,
      rpcClients: makePool([
        { hostId: 'host-a', client: hostA.client },
        { hostId: 'host-b', client: hostB.client }
      ]),
      collectCandidates: async () => ({
        directHosts: [
          {
            hostId: 'host-a',
            name: 'CI',
            runtimeId: null,
            installationId: null,
            hasLiveStatus: false
          },
          {
            hostId: 'host-b',
            name: 'Build',
            runtimeId: null,
            installationId: null,
            hasLiveStatus: false
          }
        ],
        relayedHosts: [],
        clientsByHostId: new Map([
          ['host-a', hostA.client],
          ['host-b', hostB.client]
        ])
      }),
      probeHostIdentity,
      navigateToPlace
    })
    expect(navigatedToA).toBe(true)
    expect(probeHostIdentity).toHaveBeenCalledWith('host-a', hostA.client, expect.any(Number))
    expect(navigateToPlace).toHaveBeenCalledWith(
      { hostId: 'host-a' },
      'wt-a',
      'tab-a:leaf-a',
      expect.objectContaining({ deadline: expect.any(Number), signal: expect.any(AbortSignal) })
    )

    // Fast path: when targetRuntimeId already matches a candidate, skip identity discovery.
    navigateToPlace.mockReset()
    probeHostIdentity.mockReset()
    const fastMatched = await executeMobileClientFocusRequest({
      originHostId: 'host-origin',
      originClient: origin.client,
      requestTimeoutMs: 400,
      target,
      rpcClients: makePool([{ hostId: 'host-a', client: hostA.client }]),
      collectCandidates: async () => ({
        directHosts: [
          {
            hostId: 'host-a',
            name: 'CI',
            runtimeId: 'rt-a',
            installationId: 'inst-a',
            hasLiveStatus: true
          },
          {
            hostId: 'host-b',
            name: 'Build',
            runtimeId: null,
            installationId: null,
            hasLiveStatus: false
          }
        ],
        relayedHosts: [],
        clientsByHostId: new Map([['host-a', hostA.client]])
      }),
      probeHostIdentity,
      navigateToPlace
    })
    expect(fastMatched).toBe(true)
    expect(probeHostIdentity).not.toHaveBeenCalled()
    expect(navigateToPlace).toHaveBeenCalledWith(
      { hostId: 'host-a' },
      'wt-a',
      'tab-a:leaf-a',
      expect.objectContaining({ deadline: expect.any(Number), signal: expect.any(AbortSignal) })
    )

    // If A cannot be probed and B's live runtimeId conflicts with targetRuntimeId, never navigate to B.
    navigateToPlace.mockReset()
    const offlineA = fakeClient('disconnected')
    const rejectedConflict = await executeMobileClientFocusRequest({
      originHostId: 'host-origin',
      originClient: origin.client,
      requestTimeoutMs: 120,
      target,
      rpcClients: makePool([{ hostId: 'host-b', client: hostB.client }], (hostId) =>
        hostId === 'host-a' ? offlineA.client : hostB.client
      ),
      collectCandidates: async () => ({
        directHosts: [
          {
            hostId: 'host-a',
            name: 'CI',
            runtimeId: null,
            installationId: null,
            hasLiveStatus: false
          },
          {
            hostId: 'host-b',
            name: 'Build',
            runtimeId: 'rt-b',
            installationId: 'inst-b',
            hasLiveStatus: true
          }
        ],
        relayedHosts: [],
        clientsByHostId: new Map([['host-b', hostB.client]])
      }),
      probeHostIdentity: async () => null,
      navigateToPlace
    })
    expect(rejectedConflict).toBe(false)
    expect(navigateToPlace).not.toHaveBeenCalled()
  })

  it('validates relayed client-focus panes through the scoped client even when leafId is set and falls back to working alternates', async () => {
    const origin = fakeClient('connected')
    const desktopA = fakeClient('connected', async () => ({
      id: 'relay-down',
      ok: false,
      error: { code: 'relay_unavailable', message: 'server offline on desktop A' }
    }))
    const desktopB = makeScopedTabsClient('runtime:env-b', 'term_relayed')
    const navigateToPlace = vi.fn()

    const navigated = await executeMobileClientFocusRequest({
      originHostId: 'host-origin',
      originClient: origin.client,
      requestTimeoutMs: 400,
      target: {
        handle: 'term_relayed',
        worktreeId: 'wt-1',
        tabId: 'tab-1',
        leafId: 'leaf-1',
        environmentName: 'Build Box'
      },
      rpcClients: makePool([
        { hostId: 'desktop-a', client: desktopA.client },
        { hostId: 'desktop-b', client: desktopB.client }
      ]),
      collectCandidates: async () => ({
        directHosts: [],
        relayedHosts: [
          {
            pairedHostId: 'desktop-a',
            executionHost: 'runtime:env-a',
            name: 'Build Box',
            installationId: 'inst-build'
          },
          {
            pairedHostId: 'desktop-b',
            executionHost: 'runtime:env-b',
            name: 'Build Box',
            installationId: 'inst-build'
          }
        ],
        clientsByHostId: new Map([
          ['desktop-a', desktopA.client],
          ['desktop-b', desktopB.client]
        ])
      }),
      navigateToPlace
    })
    expect(navigated).toBe(true)
    expect(desktopB.sendRequest).toHaveBeenCalledWith(
      'session.tabs.list',
      { worktree: 'id:wt-1' },
      expect.objectContaining({ envelope: { executionHost: 'runtime:env-b' } })
    )
    expect(navigateToPlace).toHaveBeenCalledTimes(1)
    expect(navigateToPlace).toHaveBeenCalledWith(
      { hostId: 'desktop-b', executionHost: 'runtime:env-b' },
      'wt-1',
      'tab-1:leaf-1',
      expect.objectContaining({ deadline: expect.any(Number), signal: expect.any(AbortSignal) })
    )

    // When a relayed route answers with no matching pane, never navigate even though leafId is present.
    navigateToPlace.mockReset()
    const emptyRelay = fakeClient('connected', async () => makeTabsResponse([]))
    const missingPane = await executeMobileClientFocusRequest({
      originHostId: 'host-origin',
      originClient: origin.client,
      requestTimeoutMs: 200,
      target: {
        handle: 'term_gone',
        worktreeId: 'wt-1',
        tabId: 'tab-1',
        leafId: 'leaf-1',
        environmentId: 'env-only'
      },
      rpcClients: makePool([{ hostId: 'desktop-a', client: emptyRelay.client }]),
      collectCandidates: async () => ({
        directHosts: [],
        relayedHosts: [
          {
            pairedHostId: 'desktop-a',
            executionHost: 'runtime:env-only',
            name: 'Only Box',
            installationId: 'inst-only'
          }
        ],
        clientsByHostId: new Map([['desktop-a', emptyRelay.client]])
      }),
      navigateToPlace
    })
    expect(missingPane).toBe(false)
    expect(navigateToPlace).not.toHaveBeenCalled()

    // Direct places keep the leaf fast path without requiring session.tabs.list.
    const directSendRequest = vi.fn<RpcClient['sendRequest']>(async () => {
      throw new Error('direct place with leafId should not need session.tabs.list')
    })
    const directHost = fakeClient('connected', directSendRequest)
    const directNavigated = await executeMobileClientFocusRequest({
      originHostId: 'host-origin',
      originClient: origin.client,
      requestTimeoutMs: 200,
      target: {
        handle: 'term_direct',
        worktreeId: 'wt-1',
        tabId: 'tab-1',
        leafId: 'leaf-1',
        targetRuntimeId: 'rt-direct'
      },
      rpcClients: makePool([{ hostId: 'host-direct', client: directHost.client }]),
      collectCandidates: async () => ({
        directHosts: [
          {
            hostId: 'host-direct',
            name: 'Direct Box',
            runtimeId: 'rt-direct',
            installationId: 'inst-direct',
            hasLiveStatus: true
          }
        ],
        relayedHosts: [],
        clientsByHostId: new Map([['host-direct', directHost.client]])
      }),
      navigateToPlace
    })
    expect(directNavigated).toBe(true)
    expect(directSendRequest).not.toHaveBeenCalled()
    expect(navigateToPlace).toHaveBeenCalledWith(
      { hostId: 'host-direct' },
      'wt-1',
      'tab-1:leaf-1',
      expect.objectContaining({ deadline: expect.any(Number), signal: expect.any(AbortSignal) })
    )
  })

  it('applies per-route RPC budgets so a stalled relay cannot starve an alternate relay while the final route gets full remaining time', async () => {
    expect(computeRouteRpcDeadline({ now: 1_000, deadline: 5_000, remainingRouteCount: 2 })).toBe(
      3_000
    )
    expect(computeRouteRpcDeadline({ now: 3_000, deadline: 5_000, remainingRouteCount: 1 })).toBe(
      5_000
    )

    const origin = fakeClient('connected')
    const stalledRelay = fakeClient('connected', () => new Promise<never>(() => {}))
    const fastRelay = makeScopedTabsClient('runtime:env-b', 'term_1')
    const dualPool = makePool([
      { hostId: 'desktop-a', client: stalledRelay.client },
      { hostId: 'desktop-b', client: fastRelay.client }
    ])
    const collectDualRelays = async () => ({
      directHosts: [],
      relayedHosts: [
        {
          pairedHostId: 'desktop-a',
          executionHost: 'runtime:env-a' as const,
          name: 'Build Box',
          installationId: 'inst-shared'
        },
        {
          pairedHostId: 'desktop-b',
          executionHost: 'runtime:env-b' as const,
          name: 'Build Box',
          installationId: 'inst-shared'
        }
      ],
      clientsByHostId: new Map([
        ['desktop-a', stalledRelay.client],
        ['desktop-b', fastRelay.client]
      ])
    })
    const navigateFocus = vi.fn()

    const focusNavigated = await executeMobileClientFocusRequest({
      originHostId: 'host-origin',
      originClient: origin.client,
      requestTimeoutMs: 160,
      target: {
        handle: 'term_1',
        worktreeId: 'wt-1',
        tabId: 'tab-1',
        leafId: 'leaf-1',
        environmentName: 'Build Box'
      },
      rpcClients: dualPool,
      collectCandidates: collectDualRelays,
      navigateToPlace: navigateFocus
    })
    expect(focusNavigated).toBe(true)
    expect(navigateFocus).toHaveBeenCalledWith(
      { hostId: 'desktop-b', executionHost: 'runtime:env-b' },
      'wt-1',
      'tab-1:leaf-1',
      expect.objectContaining({ deadline: expect.any(Number), signal: expect.any(AbortSignal) })
    )

    const navigateLink = vi.fn()
    let openCalls = 0
    const linkResult = await executeMobileTerminalLink({
      link: { id: 10, reference: { environment: 'Build Box', handle: 'term_1' }, origin: null },
      isCurrent: () => true,
      openTimeoutMs: 160,
      rpcClients: dualPool,
      collectCandidates: collectDualRelays,
      openTerminal: async () => {
        openCalls += 1
        return openCalls === 1
          ? await new Promise<never>(() => {})
          : { worktreeId: 'wt-1', paneKey: 'tab-1:leaf-1' }
      },
      navigateToPlace: navigateLink
    })
    expect(linkResult).toEqual({ kind: 'navigated' })
    expect(navigateLink).toHaveBeenCalledWith(
      { hostId: 'desktop-b', executionHost: 'runtime:env-b' },
      'wt-1',
      'tab-1:leaf-1',
      expect.objectContaining({ deadline: expect.any(Number), signal: expect.any(AbortSignal) })
    )
  })

  it('awaits a sole slow relay past the initial discovery cutoff and refuses incomplete name-only matches', async () => {
    const origin = fakeClient('connected')
    const slowRelayClient = makeScopedTabsClient('runtime:env-late', 'term_late')
    const navigateToPlace = vi.fn()

    // Minor 2: sole desktop relay finishes past the 50% discovery cutoff and still navigates within the shared deadline.
    const lateNavigated = await executeMobileClientFocusRequest({
      originHostId: 'host-origin',
      originClient: origin.client,
      requestTimeoutMs: 220,
      target: {
        handle: 'term_late',
        worktreeId: 'wt-1',
        tabId: 'tab-1',
        leafId: 'leaf-1',
        environmentName: 'Late Box'
      },
      rpcClients: makePool([{ hostId: 'desktop-late', client: slowRelayClient.client }]),
      collectCandidates: async (_clients, deadline) => ({
        directHosts: [],
        ...(await collectRelayedHostCandidates({
          relayClients: [
            {
              hostId: 'desktop-late',
              readAll: async () => {
                await new Promise((resolve) => setTimeout(resolve, 125))
                return [makeRelayHost('runtime:env-late', 'Late Box', 'inst-late')]
              }
            }
          ],
          deadline
        })),
        clientsByHostId: new Map([['desktop-late', slowRelayClient.client]])
      }),
      navigateToPlace
    })
    expect(lateNavigated).toBe(true)
    expect(navigateToPlace).toHaveBeenCalledWith(
      { hostId: 'desktop-late', executionHost: 'runtime:env-late' },
      'wt-1',
      'tab-1:leaf-1',
      expect.objectContaining({ deadline: expect.any(Number), signal: expect.any(AbortSignal) })
    )

    // Minor 3: desktop A answers 'Build Box' immediately while desktop B hangs -> refuse name-only match.
    navigateToPlace.mockReset()
    const fastDesktop = makeScopedTabsClient('runtime:env-a', 'term_1')
    const fastPool = makePool([{ hostId: 'desktop-a', client: fastDesktop.client }])
    const collectHungPair = async (
      _clients: readonly { hostId: string; client: RpcClient }[],
      deadline?: number
    ) => ({
      directHosts: [],
      ...(await collectRelayedHostCandidates({
        relayClients: [
          {
            hostId: 'desktop-a',
            readAll: async () => [makeRelayHost('runtime:env-a', 'Build Box', 'inst-a')]
          },
          { hostId: 'desktop-b', readAll: () => new Promise<never>(() => {}) }
        ],
        deadline
      })),
      clientsByHostId: new Map([['desktop-a', fastDesktop.client]])
    })

    const hungLink = await executeMobileTerminalLink({
      link: { id: 20, reference: { environment: 'Build Box', handle: 'term_1' }, origin: null },
      isCurrent: () => true,
      openTimeoutMs: 120,
      rpcClients: fastPool,
      collectCandidates: collectHungPair,
      openTerminal: async () => ({ worktreeId: 'wt-1', paneKey: 'tab-1:leaf-1' }),
      navigateToPlace
    })
    expect(hungLink).toEqual({ kind: 'unavailable' })
    expect(navigateToPlace).not.toHaveBeenCalled()

    const hungFocus = await executeMobileClientFocusRequest({
      originHostId: 'host-origin',
      originClient: origin.client,
      requestTimeoutMs: 120,
      target: {
        handle: 'term_1',
        worktreeId: 'wt-1',
        tabId: 'tab-1',
        leafId: 'leaf-1',
        environmentName: 'Build Box'
      },
      rpcClients: fastPool,
      collectCandidates: collectHungPair,
      navigateToPlace
    })
    expect(hungFocus).toBe(false)
    expect(navigateToPlace).not.toHaveBeenCalled()

    // When the slower desktop finishes past the cutoff with a distinct same-name server, report ambiguity.
    const lateAmbiguous = await executeMobileTerminalLink({
      link: { id: 22, reference: { environment: 'Build Box', handle: 'term_1' }, origin: null },
      isCurrent: () => true,
      openTimeoutMs: 220,
      rpcClients: fastPool,
      collectCandidates: async (_clients, deadline) => ({
        directHosts: [],
        ...(await collectRelayedHostCandidates({
          relayClients: [
            {
              hostId: 'desktop-a',
              readAll: async () => [makeRelayHost('runtime:env-a', 'Build Box', 'inst-a')]
            },
            {
              hostId: 'desktop-b',
              readAll: async () => {
                await new Promise((resolve) => setTimeout(resolve, 125))
                return [makeRelayHost('runtime:env-b', 'Build Box', 'inst-b')]
              }
            }
          ],
          deadline
        })),
        clientsByHostId: new Map([['desktop-a', fastDesktop.client]])
      }),
      openTerminal: async () => ({ worktreeId: 'wt-1', paneKey: 'tab-1:leaf-1' }),
      navigateToPlace
    })
    expect(lateAmbiguous).toEqual({ kind: 'ambiguous', environment: 'Build Box' })
    expect(navigateToPlace).not.toHaveBeenCalled()

    // Explicit ID match (not name-only) still succeeds immediately even while desktop B hangs.
    const idMatched = await executeMobileTerminalLink({
      link: { id: 21, reference: { environment: 'env-a', handle: 'term_1' }, origin: null },
      isCurrent: () => true,
      openTimeoutMs: 200,
      rpcClients: fastPool,
      collectCandidates: collectHungPair,
      openTerminal: async () => ({ worktreeId: 'wt-1', paneKey: 'tab-1:leaf-1' }),
      navigateToPlace
    })
    expect(idMatched).toEqual({ kind: 'navigated' })
    expect(navigateToPlace).toHaveBeenCalledWith(
      { hostId: 'desktop-a', executionHost: 'runtime:env-a' },
      'wt-1',
      'tab-1:leaf-1',
      expect.objectContaining({ deadline: expect.any(Number), signal: expect.any(AbortSignal) })
    )
  })

  it('preserves stored runtimeId and installationId when a status reply omits identity fields so idle twins still reconcile', () => {
    const stored = StoredHostProfileSchema.parse({
      id: 'host-build',
      name: 'Build Server',
      endpoint: 'https://build.example:4000',
      publicKeyB64: 'pk-build',
      lastConnected: 100,
      lastKnownRuntimeId: 'rt-build-1',
      lastKnownInstallationId: 'inst-build'
    })

    const partialDescriptor = reportedDescriptorFromStatus({
      machineName: 'build-box',
      hostPlatform: 'linux'
    })
    expect(partialDescriptor.runtimeId).toBeUndefined()
    expect(partialDescriptor.installationId).toBeUndefined()

    const updatedProfile = withReportedDescriptor(stored, partialDescriptor)
    expect(updatedProfile.lastKnownRuntimeId).toBe('rt-build-1')
    expect(updatedProfile.lastKnownInstallationId).toBe('inst-build')
    expect(updatedProfile.lastKnownMachineName).toBe('build-box')

    forgetHostDescriptor('host-build-store-test')
    recordHostDescriptorFromStatus('host-build-store-test', {
      machineName: 'build-box',
      hostPlatform: 'linux',
      runtimeId: 'rt-build-1',
      hostDescriptor: { installationId: 'inst-build' }
    })
    recordHostDescriptorFromStatus('host-build-store-test', {
      machineName: 'build-box-renamed',
      hostPlatform: 'linux'
    })
    expect(readHostDescriptor('host-build-store-test')).toMatchObject({
      machineName: 'build-box-renamed',
      runtimeId: 'rt-build-1',
      installationId: 'inst-build'
    })
    forgetHostDescriptor('host-build-store-test')

    const idleCandidate = buildDirectHostCandidate({
      hostId: 'host-build',
      name: 'Build Server',
      profile: updatedProfile
    })
    expect(
      resolveMobileTerminalEnvironmentTargets(
        { environment: 'Build Server', handle: 'term_1' },
        { hostId: 'host-laptop' },
        [idleCandidate],
        [
          {
            pairedHostId: 'host-laptop',
            executionHost: 'runtime:env-build-relayed',
            name: 'Build Server',
            installationId: 'inst-build'
          }
        ]
      )
    ).toEqual({
      kind: 'targets',
      targets: [
        { hostId: 'host-build' },
        { hostId: 'host-laptop', executionHost: 'runtime:env-build-relayed' }
      ]
    })
  })
})
