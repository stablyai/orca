import { describe, expect, it } from 'vitest'
import type { ConnectionState } from '../../../transport/connection/connection-state'
import type { BridgeConnectionSnapshot } from '../protocol/bridge-connection-snapshot'
import { BridgeConnectionCache } from './bridge-client-connection-cache'

type ObservedEpoch = {
  state: ConnectionState
  generation: number | null
  lastConnectedAt: number | null
}

function snapshot(overrides: Partial<BridgeConnectionSnapshot> = {}): BridgeConnectionSnapshot {
  return {
    state: 'connected',
    reconnectAttempt: 0,
    lastConnectedAt: 1_000,
    lastInboundAt: 1_000,
    generation: 1,
    ...overrides
  }
}

describe('BridgeConnectionCache.prime', () => {
  it('notifies listeners when same-state prime changes generation or lastConnectedAt', () => {
    const cache = new BridgeConnectionCache()
    const seen: ObservedEpoch[] = []
    cache.onStateChange((state) => {
      const held = cache.require()
      seen.push({ state, generation: held.generation, lastConnectedAt: held.lastConnectedAt })
    })

    cache.prime(snapshot({ generation: 1, lastConnectedAt: 1_000 }))
    cache.prime(snapshot({ generation: 2, lastConnectedAt: 1_000 }))
    cache.prime(snapshot({ generation: 1, lastConnectedAt: 1_000 }))
    cache.prime(snapshot({ generation: 1, lastConnectedAt: 2_000 }))

    expect(seen).toEqual([
      { state: 'connected', generation: 1, lastConnectedAt: 1_000 },
      { state: 'connected', generation: 2, lastConnectedAt: 1_000 },
      { state: 'connected', generation: 1, lastConnectedAt: 1_000 },
      { state: 'connected', generation: 1, lastConnectedAt: 2_000 }
    ])
  })

  it('stays silent when re-prime keeps state, generation, and lastConnectedAt', () => {
    const cache = new BridgeConnectionCache()
    const states: ConnectionState[] = []

    cache.prime(snapshot({ generation: 2, lastConnectedAt: 1_000, lastInboundAt: 1_500 }))
    cache.onStateChange((state) => {
      states.push(state)
    })

    const refreshed = snapshot({
      generation: 2,
      lastConnectedAt: 1_000,
      lastInboundAt: 1_900,
      reconnectAttempt: 1,
      activePath: 'relay'
    })
    cache.prime(refreshed)

    expect(states).toEqual([])
    expect(cache.require().lastInboundAt).toBe(1_900)
  })
})
