import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('react-native', () => ({ AppState: { currentState: 'active' } }))
import {
  directPairingInstallationIds,
  forgetHostInstallation,
  recordHostInstallation,
  setHostPairingRefused,
  setHostReachesOffLan
} from '../../host-descriptors/direct-pairing-installations'
import {
  subscribeSharedClientEvents,
  type SharedClientEvent
} from '../../transport/connection/shared-client-events'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { relayHostsFeed } from '../../worktree/execution-hosts/relay-hosts-feed'
import { serverRouteRpcClient } from '../../worktree/execution-hosts/server-route-rpc-client'
import { subscribeBridgeSharedClientEvents } from './bridge-shared-client-events'

function createFakeNativeClient(args?: { relayHosts?: () => readonly Record<string, unknown>[] }) {
  const listeners = new Set<(payload: unknown) => void>()
  let nextSubId = 0
  let subscribeCalls = 0
  const stateListeners = new Set<(state: 'connected' | 'disconnected') => void>()
  const client = {
    getState: () => 'connected' as const,
    getGeneration: () => 1,
    getLastConnectedAt: () => 1000,
    getReconnectAttempt: () => 0,
    onStateChange: (listener: (state: 'connected' | 'disconnected') => void) => {
      stateListeners.add(listener)
      return () => {
        stateListeners.delete(listener)
      }
    },
    sendRequest: vi.fn(async (method: string) => {
      if (method === 'mobileRelay.hosts.list') {
        return { id: 'req-1', ok: true, result: { hosts: args?.relayHosts?.() ?? [] } }
      }
      return { id: 'req-1', ok: true, result: {} }
    }),
    subscribe: vi.fn((_method: string, _params: unknown, onMessage: (payload: unknown) => void) => {
      subscribeCalls += 1
      const id = ++nextSubId
      listeners.add(onMessage)
      return () => {
        void id
        listeners.delete(onMessage)
      }
    })
  }
  return {
    client: client as unknown as RpcClient,
    sendRequest: client.sendRequest,
    getSubscribeCalls: () => subscribeCalls,
    emit: (event: SharedClientEvent) => {
      for (const listener of Array.from(listeners)) {
        listener(event)
      }
    }
  }
}

async function flushMicrotasks(turns = 4): Promise<void> {
  for (let i = 0; i < turns; i += 1) {
    await Promise.resolve()
  }
}

describe('subscribeBridgeSharedClientEvents direct pairing changes', () => {
  beforeEach(() => {
    forgetHostInstallation('host-a')
    forgetHostInstallation('host-b')
    forgetHostInstallation('host-b-clone')
    forgetHostInstallation('host-c')
  })

  afterEach(() => {
    forgetHostInstallation('host-a')
    forgetHostInstallation('host-b')
    forgetHostInstallation('host-b-clone')
    forgetHostInstallation('host-c')
  })

  it('notifies the relaying page when direct pairings change so relayed copies hide and restore immediately', () => {
    recordHostInstallation('host-a', 'inst-a', 'rt-a')
    const { client, emit } = createFakeNativeClient()
    const delivered: unknown[] = []
    const stop = subscribeBridgeSharedClientEvents({
      id: 'sub-1',
      hostId: 'host-a',
      canRefreshDirectPairings: () => true,
      client,
      isOpen: () => true,
      deliver: (payload) => delivered.push(payload)
    })

    emit({ type: 'ready' })
    delivered.length = 0

    recordHostInstallation('host-b', 'inst-b', 'rt-b')
    expect(directPairingInstallationIds('host-a')).toEqual(['inst-a', 'inst-b'])
    expect(delivered).toEqual([{ type: 'relayHostsChanged' }])
    delivered.length = 0

    recordHostInstallation('host-b', 'inst-b', 'rt-b-2')
    expect(delivered).toEqual([{ type: 'relayHostsChanged' }])
    delivered.length = 0

    // Re-recording the exact same installationId and runtimeId is a no-op.
    recordHostInstallation('host-b', 'inst-b', 'rt-b-2')
    expect(delivered).toEqual([])

    setHostPairingRefused('host-b', true)
    expect(directPairingInstallationIds('host-a')).toEqual(['inst-a'])
    expect(delivered).toEqual([{ type: 'relayHostsChanged' }])
    delivered.length = 0

    setHostPairingRefused('host-b', false)
    expect(delivered).toEqual([{ type: 'relayHostsChanged' }])
    delivered.length = 0

    forgetHostInstallation('host-b')
    expect(delivered).toEqual([{ type: 'relayHostsChanged' }])

    stop()
    delivered.length = 0
    recordHostInstallation('host-c', 'inst-c', 'rt-c')
    expect(delivered).toEqual([])
  })

  it('notifies an off-LAN relaying page only when a direct pairing becomes reachable off-LAN', () => {
    setHostReachesOffLan('host-a', true)
    recordHostInstallation('host-a', 'inst-a', 'rt-a')
    const { client, emit } = createFakeNativeClient()
    const delivered: unknown[] = []
    const stop = subscribeBridgeSharedClientEvents({
      id: 'sub-2',
      hostId: 'host-a',
      canRefreshDirectPairings: () => true,
      client,
      isOpen: () => true,
      deliver: (payload) => delivered.push(payload)
    })

    emit({ type: 'ready' })
    delivered.length = 0

    recordHostInstallation('host-b', 'inst-b', 'rt-b')
    expect(directPairingInstallationIds('host-a')).toEqual(['inst-a'])
    expect(delivered).toEqual([])

    setHostReachesOffLan('host-b', true)
    expect(directPairingInstallationIds('host-a')).toEqual(['inst-a', 'inst-b'])
    expect(delivered).toEqual([{ type: 'relayHostsChanged' }])

    stop()
  })

  it('preserves pending terminal error across local direct-pairing invalidation while held so page resubscribes and receives later events', async () => {
    recordHostInstallation('host-a', 'inst-a', 'rt-a')
    const native = createFakeNativeClient()
    let hold = false
    let releaseHold: (() => void) | null = null
    let bridgeSubscribeCount = 0

    const pageClient = {
      getState: () => 'connected' as const,
      getGeneration: () => 1,
      getLastConnectedAt: () => 1000,
      getReconnectAttempt: () => 0,
      onStateChange: () => () => undefined,
      subscribe: (_method: string, _params: unknown, deliver: (payload: unknown) => void) => {
        bridgeSubscribeCount += 1
        return subscribeBridgeSharedClientEvents({
          id: `sub-${bridgeSubscribeCount}`,
          hostId: 'host-a',
          canRefreshDirectPairings: () => true,
          client: native.client,
          isOpen: () => true,
          deliver,
          holdReplay: (_id, release) => {
            if (!hold) {
              return false
            }
            releaseHold = release
            return true
          }
        })
      }
    } as unknown as RpcClient

    const pageEvents: SharedClientEvent[] = []
    const stopPage = subscribeSharedClientEvents(pageClient, (event) => {
      pageEvents.push(event)
    })

    native.emit({ type: 'ready' })
    expect(pageEvents).toEqual([{ type: 'ready' }])
    expect(bridgeSubscribeCount).toBe(1)

    // Hold reconnect verdict, end old subscription, and error before ready on resubscription.
    hold = true
    native.emit({ type: 'end' })
    await flushMicrotasks()
    native.emit({ type: 'error', message: 'boom' })

    // Change B's effective direct pairing set while the terminal error is held.
    recordHostInstallation('host-b', 'inst-b', 'rt-b')

    // Release verdict: page must receive the error, resubscribe, and hear later events.
    hold = false
    expect(releaseHold).not.toBeNull()
    releaseHold!()
    await flushMicrotasks()

    expect(pageEvents).toContainEqual({ type: 'error', message: 'boom' })
    expect(bridgeSubscribeCount).toBe(2)

    native.emit({ type: 'ready' })
    native.emit({ type: 'relayHostsChanged' })
    expect(pageEvents).toContainEqual({ type: 'ready', replayed: true })
    expect(pageEvents.at(-1)).toEqual({ type: 'relayHostsChanged' })

    stopPage()
  })

  it('does not prematurely hide a distinct-runtimeId clone and preserves executionHost routing', async () => {
    recordHostInstallation('host-a', 'inst-a', 'rt-a')
    const native = createFakeNativeClient({
      relayHosts: () => [
        {
          hostId: 'runtime:clone-2',
          label: 'Clone 2',
          health: 'available',
          relay: 'ready',
          installationId: 'inst-b',
          runtimeId: 'rt-clone-2'
        },
        {
          hostId: 'runtime:env-c',
          label: 'Desktop C',
          health: 'available',
          relay: 'ready',
          installationId: 'inst-c',
          runtimeId: 'rt-c'
        }
      ]
    })
    const loaded = await relayHostsFeed(native.client).readAll()
    expect(loaded).toHaveLength(2)

    const delivered: unknown[] = []
    const stop = subscribeBridgeSharedClientEvents({
      id: 'sub-clone',
      hostId: 'host-a',
      canRefreshDirectPairings: () => true,
      client: native.client,
      isOpen: () => true,
      deliver: (payload) => delivered.push(payload)
    })

    native.emit({ type: 'ready' })
    delivered.length = 0

    // Direct pairing to clone 1 notifies the page so per-relay runtimeId filtering refreshes immediately.
    recordHostInstallation('host-b', 'inst-b', 'rt-clone-1')
    expect(delivered).toEqual([{ type: 'relayHostsChanged' }])
    delivered.length = 0

    // Distinct relayed hosts remain routed via their own executionHost through A.
    const cloneRoute = serverRouteRpcClient(native.client, 'runtime:clone-2')
    const cRoute = serverRouteRpcClient(native.client, 'runtime:env-c')
    expect(cloneRoute.getState()).toBe('connected')
    expect(cRoute.getState()).toBe('connected')
    expect(cloneRoute.requestRoute?.(undefined)?.intermediary).toBe(native.client)
    expect(cRoute.requestRoute?.(undefined)?.intermediary).toBe(native.client)

    // Matching host-c (inst-c, rt-c) still notifies immediately.
    recordHostInstallation('host-c', 'inst-c', 'rt-c')
    expect(delivered).toEqual([{ type: 'relayHostsChanged' }])

    stop()
  })
})
