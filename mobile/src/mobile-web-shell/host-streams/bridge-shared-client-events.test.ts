import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  directPairingInstallationIds,
  forgetHostInstallation,
  recordHostInstallation,
  setHostPairingRefused,
  setHostReachesOffLan
} from '../../host-descriptors/direct-pairing-installations'
import type { SharedClientEvent } from '../../transport/connection/shared-client-events'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { subscribeBridgeSharedClientEvents } from './bridge-shared-client-events'

function createFakeClient() {
  let emit: ((payload: unknown) => void) | null = null
  const client = {
    getState: () => 'connected' as const,
    onStateChange: () => () => undefined,
    subscribe: vi.fn((_method: string, _params: unknown, onMessage: (payload: unknown) => void) => {
      emit = onMessage
      return () => {
        emit = null
      }
    })
  }
  return {
    client: client as unknown as RpcClient,
    emit: (event: SharedClientEvent) => emit?.(event)
  }
}

describe('subscribeBridgeSharedClientEvents direct pairing changes', () => {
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

  it('notifies the relaying page when direct pairings change so relayed copies hide and restore immediately', () => {
    recordHostInstallation('host-a', 'inst-a', 'rt-a')
    const { client, emit } = createFakeClient()
    const delivered: unknown[] = []
    const stop = subscribeBridgeSharedClientEvents({
      id: 'sub-1',
      hostId: 'host-a',
      client,
      isOpen: () => true,
      deliver: (payload) => delivered.push(payload)
    })

    emit({ type: 'ready' })
    delivered.length = 0

    // Order 1: A connected first, then B connects directly.
    recordHostInstallation('host-b', 'inst-b', 'rt-b')
    expect(directPairingInstallationIds('host-a')).toEqual(['inst-a', 'inst-b'])
    expect(delivered).toEqual([{ type: 'relayHostsChanged' }])
    delivered.length = 0

    // Same installation restarting in place does not change the pairing id set.
    recordHostInstallation('host-b', 'inst-b', 'rt-b-2')
    expect(delivered).toEqual([])

    // Refusing B restores A's relayed copy immediately.
    setHostPairingRefused('host-b', true)
    expect(directPairingInstallationIds('host-a')).toEqual(['inst-a'])
    expect(delivered).toEqual([{ type: 'relayHostsChanged' }])
    delivered.length = 0

    // Restoring B hides A's relayed copy again.
    setHostPairingRefused('host-b', false)
    expect(delivered).toEqual([{ type: 'relayHostsChanged' }])
    delivered.length = 0

    // Forgetting B restores A's relayed copy.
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
    const { client, emit } = createFakeClient()
    const delivered: unknown[] = []
    const stop = subscribeBridgeSharedClientEvents({
      id: 'sub-2',
      hostId: 'host-a',
      client,
      isOpen: () => true,
      deliver: (payload) => delivered.push(payload)
    })

    emit({ type: 'ready' })
    delivered.length = 0

    // LAN-only B must not hide A's off-LAN relayed copy.
    recordHostInstallation('host-b', 'inst-b', 'rt-b')
    expect(directPairingInstallationIds('host-a')).toEqual(['inst-a'])
    expect(delivered).toEqual([])

    // Once B becomes reachable off-LAN, A's page must refresh to hide the relayed copy.
    setHostReachesOffLan('host-b', true)
    expect(directPairingInstallationIds('host-a')).toEqual(['inst-a', 'inst-b'])
    expect(delivered).toEqual([{ type: 'relayHostsChanged' }])

    stop()
  })
})
