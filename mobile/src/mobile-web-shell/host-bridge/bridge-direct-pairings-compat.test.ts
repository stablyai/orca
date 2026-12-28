import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('react-native', () => ({ AppState: { currentState: 'active' } }))
vi.mock('../../worktree/execution-hosts/direct-pairing-installations-read', async () => {
  return await import('../../worktree/execution-hosts/direct-pairing-installations-read.web')
})

import {
  directPairingIdentities,
  directPairingInstallationIds,
  forgetHostInstallation,
  recordHostInstallation,
  setHostPairingRefused
} from '../../host-descriptors/direct-pairing-installations'
import type { MobileRelayHost } from '../../../../src/shared/remote-runtime/relay/mobile-relay-hosts-contract'
import type { SharedClientEvent } from '../../transport/connection/shared-client-events'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { relayHostsFeed } from '../../worktree/execution-hosts/relay-hosts-feed'
import { serverRouteRpcClient } from '../../worktree/execution-hosts/server-route-rpc-client'
import { createBridgeRpcClient } from '../bridge/bridge-rpc-client'
import { BRIDGE_DIRECT_PAIRINGS_VERB } from '../bridge/native-capabilities/bridge-direct-pairings-verb'
import { BRIDGE_PROTOCOL_VERSION } from '../bridge/protocol/bridge-frame-fields'
import type { BridgeSessionBack } from './bridge-host-back'
import { bridgeId, clientFrame, flushBridge } from '../test-support/bridge-host-test-fakes'

async function flushTicks(): Promise<void> {
  await flushBridge()
  for (let i = 0; i < 10; i += 1) {
    await new Promise<void>((resolve) => queueMicrotask(resolve))
  }
}
import { createBridgeHost } from './bridge-host'

const b1: MobileRelayHost = {
  hostId: 'runtime:env-b',
  label: 'Desktop B',
  health: 'available',
  relay: 'ready',
  installationId: 'inst-b',
  runtimeId: 'rt-b1',
  rowChanges: true
}
const bPrime: MobileRelayHost = {
  hostId: 'runtime:clone-2',
  label: 'Desktop B Clone',
  health: 'available',
  relay: 'ready',
  installationId: 'inst-b',
  runtimeId: 'rt-b2',
  rowChanges: true
}
const c: MobileRelayHost = {
  hostId: 'runtime:env-c',
  label: 'Desktop C',
  health: 'available',
  relay: 'ready',
  installationId: 'inst-c',
  runtimeId: 'rt-c',
  rowChanges: true
}

function createHostHarness(args?: {
  relayHosts?: () => readonly MobileRelayHost[]
  sessionEstablished?: boolean
  sessionBack?: BridgeSessionBack
  postOverride?: (json: string) => void
}) {
  const posted: Record<string, unknown>[] = []
  const nativeListeners = new Set<(payload: unknown) => void>()
  const client = {
    getState: () => 'connected' as const,
    getGeneration: () => 2,
    getLastConnectedAt: () => 2000,
    getReconnectAttempt: () => 0,
    onStateChange: () => () => undefined,
    onConnectionPathChange: () => () => undefined,
    sendRequest: vi.fn(async (method: string) => {
      if (method === 'mobileRelay.hosts.list') {
        return { id: 'req-1', ok: true, result: { hosts: args?.relayHosts?.() ?? [b1, bPrime, c] } }
      }
      return { id: 'req-1', ok: true, result: {} }
    }),
    subscribe: vi.fn((_method: string, _params: unknown, onMessage: (payload: unknown) => void) => {
      nativeListeners.add(onMessage)
      return () => {
        nativeListeners.delete(onMessage)
      }
    })
  } as unknown as RpcClient

  const host = createBridgeHost({
    client,
    buildId: 'test-build',
    sessionId: 'session-1',
    route: { pathname: '/h/host-a/hosts', params: {} },
    pageRoutes: ['/h/[hostId]/hosts'],
    routeGrants: [BRIDGE_DIRECT_PAIRINGS_VERB, 'mobileRelay.hosts.list'],
    host: { id: 'host-a', name: 'Desktop A', endpoint: 'ws://127.0.0.1:4100', lastConnected: 0 },
    sessionEstablished: args?.sessionEstablished ?? false,
    sessionBack: args?.sessionBack,
    post: (json) => {
      posted.push(JSON.parse(json) as Record<string, unknown>)
      args?.postOverride?.(json)
    },
    readStorage: () => ({ storage: {}, storageOversize: [] }),
    readClientIdentity: () => null,
    serveNativeVerb: async (verb, params) => {
      if (verb === BRIDGE_DIRECT_PAIRINGS_VERB) {
        const includeRuntimeIds =
          typeof params === 'object' &&
          params !== null &&
          'includeRuntimeIds' in params &&
          params.includeRuntimeIds === true
        const installationIds = directPairingInstallationIds('host-a')
        return includeRuntimeIds
          ? { installationIds, pairings: directPairingIdentities('host-a') }
          : { installationIds }
      }
      throw new Error(`unexpected verb: ${verb}`)
    },
    onNavigate: () => undefined,
    onExternalLink: () => undefined,
    onHaptic: () => undefined,
    onNavigateBack: () => 'nothing-to-pop',
    onStorageWrite: () => undefined,
    onPageFault: () => undefined,
    onPageReady: () => undefined,
    onPagePainted: () => undefined,
    onPageBackClaim: () => undefined,
    onPageLocation: () => undefined,
    onTerminalKeyRailClaim: () => undefined,
    onRouteParamClear: () => undefined,
    onRouteRefused: () => undefined,
    bypassesVerdict: () => true
  })

  const send = (message: Parameters<typeof clientFrame>[0]) => {
    host.receive(clientFrame(message))
  }
  const emitNative = (event: SharedClientEvent) => {
    for (const listener of Array.from(nativeListeners)) {
      listener(event)
    }
  }
  const streamEvents = () =>
    posted.filter((frame) => frame.type === 'event').map((frame) => frame.payload)

  return {
    host,
    posted,
    send,
    emitNative,
    streamEvents,
    clearPosted: () => {
      posted.length = 0
    }
  }
}

describe('createBridgeHost direct pairings capability negotiation', () => {
  beforeEach(() => {
    forgetHostInstallation('host-a')
    forgetHostInstallation('host-b')
    forgetHostInstallation('host-c')
  })

  afterEach(() => {
    forgetHostInstallation('host-a')
    forgetHostInstallation('host-b')
    forgetHostInstallation('host-c')
  })

  it('does not emit synthetic relayHostsChanged to an old page while preserving real relay events', async () => {
    recordHostInstallation('host-a', 'inst-a', 'rt-a')
    const harness = createHostHarness()
    harness.send({ type: 'ready' })
    harness.send({
      type: 'subscribe',
      id: bridgeId(1),
      method: 'runtime.clientEvents.subscribe',
      params: null
    })
    harness.emitNative({ type: 'ready' })

    harness.send({
      type: 'request',
      id: bridgeId(2),
      method: BRIDGE_DIRECT_PAIRINGS_VERB,
      params: {}
    })
    await flushBridge()
    const reply = harness.posted.find((f) => f.type === 'reply' && f.id === bridgeId(2))
    expect(reply?.payload).toMatchObject({ ok: true, result: { installationIds: ['inst-a'] } })

    harness.clearPosted()
    recordHostInstallation('host-b', 'inst-b', 'rt-b1')
    expect(harness.streamEvents()).toEqual([])

    harness.emitNative({ type: 'relayHostsChanged' })
    expect(harness.streamEvents()).toEqual([{ type: 'relayHostsChanged' }])

    harness.host.dispose()
  })

  function createPagePair() {
    let deliverToPage: ((json: string) => void) | null = null
    let activeHost: ReturnType<typeof createHostHarness> | null = null
    const queued: string[] = []
    const pageClient = createBridgeRpcClient({
      send: (json) => {
        if (activeHost) {
          activeHost.host.receive(json)
        } else {
          queued.push(json)
        }
      },
      onMessage: (handler) => {
        deliverToPage = handler
        return () => {
          if (deliverToPage === handler) {
            deliverToPage = null
          }
        }
      }
    })
    return {
      pageClient,
      deliver: (json: string) => deliverToPage?.(json),
      attachHost: (host: ReturnType<typeof createHostHarness>) => {
        activeHost = host
        while (queued.length > 0) {
          host.host.receive(queued.shift()!)
        }
      }
    }
  }

  it('preserves capability across old-generation state ready resend for live createBridgeRpcClient', async () => {
    recordHostInstallation('host-a', 'inst-a', 'rt-a')
    const pair = createPagePair()
    const host = createHostHarness({ postOverride: pair.deliver })
    pair.attachHost(host)

    const feed = relayHostsFeed(pair.pageClient)
    const stopFeed = feed.subscribe(() => undefined, true)
    await flushTicks()
    host.emitNative({ type: 'ready' })
    await flushTicks()
    expect(feed.getSnapshot()?.map((h) => h.hostId)).toEqual([
      'runtime:env-b',
      'runtime:clone-2',
      'runtime:env-c'
    ])

    // Send an older generation state frame: createBridgeRpcClient automatically resends ready.
    const initCountBefore = host.posted.filter((f) => f.type === 'init').length
    const requestsBefore = host.posted.filter((f) => f.type === 'reply').length
    pair.deliver(
      JSON.stringify({
        v: BRIDGE_PROTOCOL_VERSION,
        type: 'state',
        connection: {
          state: 'connected',
          generation: 0,
          lastConnectedAt: 500,
          lastInboundAt: null,
          reconnectAttempt: 0
        }
      })
    )
    await flushTicks()
    expect(host.posted.filter((f) => f.type === 'init').length).toBeGreaterThan(initCountBefore)

    // Direct B connects: page must immediately hide duplicate B and keep B-prime and C.
    recordHostInstallation('host-b', 'inst-b', 'rt-b1')
    await flushTicks()
    expect(host.posted.filter((f) => f.type === 'reply').length).toBeGreaterThan(requestsBefore)
    expect(feed.getSnapshot()?.map((h) => h.hostId)).toEqual(['runtime:clone-2', 'runtime:env-c'])
    expect(feed.getAllSnapshot()?.map((h) => h.hostId)).toEqual([
      'runtime:env-b',
      'runtime:clone-2',
      'runtime:env-c'
    ])
    expect(
      serverRouteRpcClient(pair.pageClient, 'runtime:clone-2').requestRoute?.(undefined)
        ?.intermediary
    ).toBe(pair.pageClient)

    // Refusal restores B immediately.
    setHostPairingRefused('host-b', true)
    await flushTicks()
    expect(feed.getSnapshot()?.map((h) => h.hostId)).toEqual([
      'runtime:env-b',
      'runtime:clone-2',
      'runtime:env-c'
    ])

    stopFeed()
    host.host.dispose()
    pair.pageClient.close()
  })

  it('preserves capability across createBridgeHost rebuild for the same live document and never leaks to unestablished host', async () => {
    recordHostInstallation('host-a', 'inst-a', 'rt-a')
    const pair = createPagePair()
    let activeHost = createHostHarness({ postOverride: pair.deliver })
    pair.attachHost(activeHost)

    const feed = relayHostsFeed(pair.pageClient)
    const stopFeed = feed.subscribe(() => undefined, true)
    await flushTicks()
    activeHost.emitNative({ type: 'ready' })
    await flushTicks()
    expect(feed.getSnapshot()?.map((h) => h.hostId)).toEqual([
      'runtime:env-b',
      'runtime:clone-2',
      'runtime:env-c'
    ])

    // Rebuild createBridgeHost beneath the same live page document using sessionBack.
    const sessionBack = activeHost.host.readSessionBack()
    expect(sessionBack.directPairingRuntimeIds).toBe(true)
    activeHost.host.dispose()
    activeHost = createHostHarness({
      sessionEstablished: true,
      sessionBack,
      postOverride: pair.deliver
    })
    pair.attachHost(activeHost)
    activeHost.send({
      type: 'subscribe',
      id: bridgeId(20),
      method: 'runtime.clientEvents.subscribe',
      params: null
    })
    activeHost.emitNative({ type: 'ready' })
    await flushTicks()
    activeHost.clearPosted()

    recordHostInstallation('host-b', 'inst-b', 'rt-b1')
    expect(activeHost.streamEvents()).toContainEqual({ type: 'relayHostsChanged' })
    await flushTicks()
    expect(feed.getSnapshot()?.map((h) => h.hostId)).toEqual(['runtime:clone-2', 'runtime:env-c'])

    // Unestablished host constructed with prior sessionBack must NOT inherit capability.
    const freshHost = createHostHarness({
      sessionEstablished: false,
      sessionBack
    })
    freshHost.send({ type: 'ready' })
    freshHost.send({
      type: 'subscribe',
      id: bridgeId(10),
      method: 'runtime.clientEvents.subscribe',
      params: null
    })
    freshHost.emitNative({ type: 'ready' })
    freshHost.clearPosted()
    recordHostInstallation('host-c', 'inst-c', 'rt-c')
    expect(freshHost.streamEvents()).toEqual([])

    freshHost.host.dispose()
    stopFeed()
    activeHost.host.dispose()
    pair.pageClient.close()
  })

  it('emits synthetic relayHostsChanged to a capable new page and resets on page reload to an old page', async () => {
    recordHostInstallation('host-a', 'inst-a', 'rt-a')
    const harness = createHostHarness()
    harness.send({ type: 'ready', directPairingRuntimeIds: true })
    harness.send({
      type: 'subscribe',
      id: bridgeId(1),
      method: 'runtime.clientEvents.subscribe',
      params: null
    })
    harness.emitNative({ type: 'ready' })
    harness.clearPosted()

    recordHostInstallation('host-b', 'inst-b', 'rt-b1')
    expect(harness.streamEvents()).toEqual([{ type: 'relayHostsChanged' }])
    harness.clearPosted()

    setHostPairingRefused('host-b', true)
    expect(harness.streamEvents()).toEqual([{ type: 'relayHostsChanged' }])
    harness.clearPosted()

    // Reload to old page: ready without directPairingRuntimeIds resets capability to off.
    harness.send({ type: 'cancel', target: 'subscription', id: bridgeId(1) })
    await flushBridge()
    harness.send({ type: 'ready' })
    harness.send({
      type: 'subscribe',
      id: bridgeId(3),
      method: 'runtime.clientEvents.subscribe',
      params: null
    })
    harness.emitNative({ type: 'ready' })
    harness.send({
      type: 'request',
      id: bridgeId(4),
      method: BRIDGE_DIRECT_PAIRINGS_VERB,
      params: {}
    })
    await flushBridge()
    harness.clearPosted()

    recordHostInstallation('host-c', 'inst-c', 'rt-c')
    expect(harness.streamEvents()).toEqual([])

    harness.emitNative({ type: 'relayHostsChanged' })
    expect(harness.streamEvents()).toEqual([{ type: 'relayHostsChanged' }])

    harness.host.dispose()
  })
})
