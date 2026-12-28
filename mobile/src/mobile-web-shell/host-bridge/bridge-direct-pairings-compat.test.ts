import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  directPairingIdentities,
  directPairingInstallationIds,
  forgetHostInstallation,
  recordHostInstallation,
  setHostPairingRefused
} from '../../host-descriptors/direct-pairing-installations'
import { BRIDGE_DIRECT_PAIRINGS_VERB } from '../bridge/native-capabilities/bridge-direct-pairings-verb'
import type { SharedClientEvent } from '../../transport/connection/shared-client-events'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { bridgeId, clientFrame, flushBridge } from '../test-support/bridge-host-test-fakes'
import { createBridgeHost } from './bridge-host'

const SESSION_ID = 'session-1'

function createHostHarness() {
  const posted: Record<string, unknown>[] = []
  const nativeListeners = new Set<(payload: unknown) => void>()
  const client = {
    getState: () => 'connected' as const,
    getGeneration: () => 1,
    getLastConnectedAt: () => 1000,
    getReconnectAttempt: () => 0,
    onStateChange: () => () => undefined,
    onConnectionPathChange: () => () => undefined,
    sendRequest: vi.fn(async () => ({ id: 'req-1', ok: true, result: {} })),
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
    sessionId: SESSION_ID,
    route: { pathname: '/h/host-a/hosts', params: {} },
    pageRoutes: ['/h/[hostId]/hosts'],
    routeGrants: [BRIDGE_DIRECT_PAIRINGS_VERB],
    host: { id: 'host-a', name: 'Desktop A', endpoint: 'ws://127.0.0.1:4100', lastConnected: 0 },
    sessionEstablished: false,
    post: (json) => {
      posted.push(JSON.parse(json) as Record<string, unknown>)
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

describe('createBridgeHost direct pairings backward compatibility', () => {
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

    // Old page calls native.pairings.installations with {} (no includeRuntimeIds).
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
    // Direct B connects: new shell MUST NOT trigger legacy old page to hide clone B-prime.
    recordHostInstallation('host-b', 'inst-b', 'rt-b1')
    expect(harness.streamEvents()).toEqual([])

    // Real server relayHostsChanged still delivers to the old page.
    harness.emitNative({ type: 'relayHostsChanged' })
    expect(harness.streamEvents()).toEqual([{ type: 'relayHostsChanged' }])

    harness.host.dispose()
  })

  it('emits synthetic relayHostsChanged to a capable new page and resets on page reload to an old page', async () => {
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

    // New page opts into runtime identities.
    harness.send({
      type: 'request',
      id: bridgeId(2),
      method: BRIDGE_DIRECT_PAIRINGS_VERB,
      params: { includeRuntimeIds: true }
    })
    await flushBridge()
    harness.clearPosted()

    // Direct B connect and refusal notify the capable new page immediately.
    recordHostInstallation('host-b', 'inst-b', 'rt-b1')
    expect(harness.streamEvents()).toEqual([{ type: 'relayHostsChanged' }])
    harness.clearPosted()

    setHostPairingRefused('host-b', true)
    expect(harness.streamEvents()).toEqual([{ type: 'relayHostsChanged' }])
    harness.clearPosted()

    // Page reloads to an old page: ready resets the capability flag.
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

    // Real server relayHostsChanged still delivers after reload.
    harness.emitNative({ type: 'relayHostsChanged' })
    expect(harness.streamEvents()).toEqual([{ type: 'relayHostsChanged' }])

    harness.host.dispose()
  })
})
