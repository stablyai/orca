import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('react-native', () => ({ AppState: { currentState: 'active' } }))
vi.mock('./direct-pairing-installations-read', async () => {
  return await import('./direct-pairing-installations-read.web')
})

import {
  directPairingIdentities,
  directPairingInstallationIds,
  forgetHostInstallation,
  noteHostEndpointReplaced,
  recordHostInstallation,
  setHostPairingRefused
} from '../../host-descriptors/direct-pairing-installations'
import {
  BRIDGE_DIRECT_PAIRINGS_VERB,
  directPairingsResultSchema
} from '../../mobile-web-shell/bridge/native-capabilities/bridge-direct-pairings-verb'
import { subscribeBridgeSharedClientEvents } from '../../mobile-web-shell/host-streams/bridge-shared-client-events'
import type { MobileRelayHost } from '../../../../src/shared/remote-runtime/relay/mobile-relay-hosts-contract'
import type { SharedClientEvent } from '../../transport/connection/shared-client-events'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { relayHostsFeed } from './relay-hosts-feed'
import { serverRouteRpcClient } from './server-route-rpc-client'

async function flushAsync(turns = 8): Promise<void> {
  for (let i = 0; i < turns; i += 1) {
    await new Promise<void>((resolve) => queueMicrotask(resolve))
  }
}

function createConnectedBridgeHarness(args: {
  relayHosts: () => readonly MobileRelayHost[]
  callNativeVerb?: (verb: string, params: unknown) => Promise<{ result: unknown }>
}) {
  const nativeListeners = new Set<(payload: unknown) => void>()
  const nativeClient = {
    getState: () => 'connected' as const,
    getGeneration: () => 1,
    getLastConnectedAt: () => 1000,
    getReconnectAttempt: () => 0,
    onStateChange: () => () => undefined,
    sendRequest: vi.fn(async (method: string) => {
      if (method === 'mobileRelay.hosts.list') {
        return { id: 'req-1', ok: true, result: { hosts: args.relayHosts() } }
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

  let subSeq = 0
  const pageClient = {
    getState: () => 'connected' as const,
    getGeneration: () => 1,
    getLastConnectedAt: () => 1000,
    getReconnectAttempt: () => 0,
    onStateChange: () => () => undefined,
    getShellSession: () => ({ grants: { native: [BRIDGE_DIRECT_PAIRINGS_VERB] } }),
    callNativeVerb: vi.fn(async (verb: string, params: unknown) => {
      if (args.callNativeVerb) {
        return args.callNativeVerb(verb, params)
      }
      const includeRuntimeIds =
        typeof params === 'object' &&
        params !== null &&
        'includeRuntimeIds' in params &&
        params.includeRuntimeIds === true
      const installationIds = directPairingInstallationIds('host-a')
      return {
        result: includeRuntimeIds
          ? { installationIds, pairings: directPairingIdentities('host-a') }
          : { installationIds }
      }
    }),
    sendRequest: (method: string, params?: unknown) => nativeClient.sendRequest(method, params),
    subscribe: (method: string, params: unknown, deliver: (payload: unknown) => void) => {
      if (method === 'runtime.clientEvents.subscribe') {
        subSeq += 1
        return subscribeBridgeSharedClientEvents({
          id: `page-sub-${subSeq}`,
          hostId: 'host-a',
          canRefreshDirectPairings: () => true,
          client: nativeClient,
          isOpen: () => true,
          deliver
        })
      }
      return () => undefined
    }
  } as unknown as RpcClient

  const feed = relayHostsFeed(pageClient)
  const stop = feed.subscribe(() => undefined, true)
  const emitNative = (event: SharedClientEvent) => {
    for (const listener of Array.from(nativeListeners)) {
      listener(event)
    }
  }
  emitNative({ type: 'ready' })

  return {
    nativeClient,
    pageClient,
    feed,
    emitNative,
    dispose: () => stop()
  }
}

describe('relayHostsFeed per-relay identity filtering', () => {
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

  it('warm cache: pairing B then C hides only C and keeps distinct clone B-prime visible', async () => {
    recordHostInstallation('host-a', 'inst-a', 'rt-a')
    const harness = createConnectedBridgeHarness({ relayHosts: () => [bPrime, c] })
    // Warm the native cache.
    await relayHostsFeed(harness.nativeClient).readAll()
    await flushAsync()
    expect(harness.feed.getSnapshot()?.map((h) => h.hostId)).toEqual([
      'runtime:clone-2',
      'runtime:env-c'
    ])

    recordHostInstallation('host-b', 'inst-b', 'rt-b1')
    await flushAsync()
    expect(harness.feed.getSnapshot()?.map((h) => h.hostId)).toEqual([
      'runtime:clone-2',
      'runtime:env-c'
    ])

    recordHostInstallation('host-c', 'inst-c', 'rt-c')
    await flushAsync()
    expect(harness.feed.getSnapshot()?.map((h) => h.hostId)).toEqual(['runtime:clone-2'])
    expect(harness.feed.getAllSnapshot()?.map((h) => h.hostId)).toEqual([
      'runtime:clone-2',
      'runtime:env-c'
    ])
    harness.dispose()
  })

  it('cold cache: pairing B alone never hides distinct clone B-prime', async () => {
    recordHostInstallation('host-a', 'inst-a', 'rt-a')
    const harness = createConnectedBridgeHarness({ relayHosts: () => [bPrime, c] })
    await flushAsync()
    expect(harness.feed.getSnapshot()?.map((h) => h.hostId)).toEqual([
      'runtime:clone-2',
      'runtime:env-c'
    ])

    recordHostInstallation('host-b', 'inst-b', 'rt-b1')
    await flushAsync()
    expect(harness.feed.getSnapshot()?.map((h) => h.hostId)).toEqual([
      'runtime:clone-2',
      'runtime:env-c'
    ])
    harness.dispose()
  })

  it('mixed clones: pairing B hides duplicate B immediately while keeping B-prime visible and routed', async () => {
    recordHostInstallation('host-a', 'inst-a', 'rt-a')
    const harness = createConnectedBridgeHarness({ relayHosts: () => [b1, bPrime] })
    await flushAsync()
    expect(harness.feed.getSnapshot()?.map((h) => h.hostId)).toEqual([
      'runtime:env-b',
      'runtime:clone-2'
    ])

    recordHostInstallation('host-b', 'inst-b', 'rt-b1')
    await flushAsync()
    expect(harness.feed.getSnapshot()?.map((h) => h.hostId)).toEqual(['runtime:clone-2'])
    expect(harness.feed.getAllSnapshot()?.map((h) => h.hostId)).toEqual([
      'runtime:env-b',
      'runtime:clone-2'
    ])
    const cloneRoute = serverRouteRpcClient(harness.pageClient, 'runtime:clone-2')
    expect(cloneRoute.getState()).toBe('connected')
    expect(cloneRoute.requestRoute?.(undefined)?.intermediary).toBe(harness.pageClient)
    harness.dispose()
  })

  it('updates visible list when runtimeId changes with unchanged installationId', async () => {
    recordHostInstallation('host-a', 'inst-a', 'rt-a')
    recordHostInstallation('host-b', 'inst-b', 'rt-b1')
    const harness = createConnectedBridgeHarness({ relayHosts: () => [b1, bPrime] })
    await flushAsync()
    expect(harness.feed.getSnapshot()?.map((h) => h.hostId)).toEqual(['runtime:clone-2'])

    // In-place restart rt-b1 -> rt-b3 keeps rt-b1 in staleRuntimeIds so duplicate b1 stays hidden.
    recordHostInstallation('host-b', 'inst-b', 'rt-b3')
    await flushAsync()
    expect(harness.feed.getSnapshot()?.map((h) => h.hostId)).toEqual(['runtime:clone-2'])

    // Endpoint replacement pointing host-b at rt-b2 now hides bPrime and shows b1.
    noteHostEndpointReplaced('host-b')
    recordHostInstallation('host-b', 'inst-b', 'rt-b2')
    await flushAsync()
    expect(harness.feed.getSnapshot()?.map((h) => h.hostId)).toEqual(['runtime:env-b'])
    harness.dispose()
  })

  it('falls back to installationId-only filtering on an older shell without runtime identities', async () => {
    recordHostInstallation('host-a', 'inst-a', 'rt-a')
    const harness = createConnectedBridgeHarness({
      relayHosts: () => [b1, c],
      callNativeVerb: async (_verb, params) => {
        if (
          typeof params === 'object' &&
          params !== null &&
          'includeRuntimeIds' in params &&
          params.includeRuntimeIds === true
        ) {
          throw new Error('invalid params')
        }
        return { result: { installationIds: directPairingInstallationIds('host-a') } }
      }
    })
    await flushAsync()
    recordHostInstallation('host-b', 'inst-b', 'rt-b1')
    await flushAsync()
    expect(harness.feed.getSnapshot()?.map((h) => h.hostId)).toEqual(['runtime:env-c'])
    expect(
      directPairingsResultSchema.safeParse({
        installationIds: directPairingInstallationIds('host-a')
      }).success
    ).toBe(true)
    harness.dispose()
  })

  it('handles both connection orders, refusal, and forget for normal hosts', async () => {
    // Order 1: A first, then direct B, then refuse, restore, forget.
    recordHostInstallation('host-a', 'inst-a', 'rt-a')
    const h1 = createConnectedBridgeHarness({ relayHosts: () => [b1, c] })
    await flushAsync()
    expect(h1.feed.getSnapshot()?.map((h) => h.hostId)).toEqual(['runtime:env-b', 'runtime:env-c'])

    recordHostInstallation('host-b', 'inst-b', 'rt-b1')
    await flushAsync()
    expect(h1.feed.getSnapshot()?.map((h) => h.hostId)).toEqual(['runtime:env-c'])

    setHostPairingRefused('host-b', true)
    await flushAsync()
    expect(h1.feed.getSnapshot()?.map((h) => h.hostId)).toEqual(['runtime:env-b', 'runtime:env-c'])

    setHostPairingRefused('host-b', false)
    await flushAsync()
    expect(h1.feed.getSnapshot()?.map((h) => h.hostId)).toEqual(['runtime:env-c'])

    forgetHostInstallation('host-b')
    await flushAsync()
    expect(h1.feed.getSnapshot()?.map((h) => h.hostId)).toEqual(['runtime:env-b', 'runtime:env-c'])
    h1.dispose()

    // Order 2: B first, then A.
    recordHostInstallation('host-b', 'inst-b', 'rt-b1')
    const h2 = createConnectedBridgeHarness({ relayHosts: () => [b1, c] })
    await flushAsync()
    expect(h2.feed.getSnapshot()?.map((h) => h.hostId)).toEqual(['runtime:env-c'])
    h2.dispose()
  })
})
