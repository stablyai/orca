import { afterEach, describe, expect, it, vi } from 'vitest'
import { watchHostRevocation } from './host-revocation-watch'
import { MobileDirectFallback } from './mobile-direct-fallback'
import { MobileEndpointSupervisor } from './mobile-endpoint-supervisor'
import {
  dependencies,
  FakeRelaySession,
  FakeSession,
  host,
  relay
} from './mobile-endpoint-supervisor-test-fakes'
import { createStableLogicalRpcClient } from './stable-logical-rpc-client'

vi.mock('../../host-credentials/pairing-keychain', () => ({
  deletePairingKeychainItem: vi.fn(),
  readPairingKeychainItem: vi.fn(),
  writePairingKeychainItem: vi.fn()
}))
vi.mock('react-native', () => ({ Platform: { OS: 'ios' } }))

const tunnel = 'wss://tunnel.example.org/orca'
const remoteEndpoint = () => tunnel
const primary = host.endpoint

describe('ordered direct routes on one paired host', () => {
  afterEach(() => vi.useRealTimers())

  it('keeps the pairing when a learned LAN probe refuses and the paired remote is unreachable', async () => {
    const logical = createStableLogicalRpcClient(new FakeSession('reconnecting'), 'relay')
    const refusedLan = Object.assign(new FakeSession('auth-failed'), {
      hasVerifiedPairingRejection: () => true
    })
    const fallback = new MobileDirectFallback(logical, null, remoteEndpoint, (endpoint) => {
      if (endpoint === tunnel) {
        throw new Error('Gateway unreachable')
      }
      return refusedLan
    })
    try {
      fallback.updateLanEndpoints([primary])
      expect(await fallback.openBestDirect(new AbortController().signal)).toBeNull()
      expect(logical.isPairingRejected()).toBe(false)
    } finally {
      fallback.stop()
      logical.close()
    }
  })

  it('honors a terminal paired-remote refusal even on a later offline round', async () => {
    vi.useFakeTimers()
    const lan = new FakeSession('reconnecting')
    const logical = createStableLogicalRpcClient(lan, 'lan')
    const revocations: boolean[] = []
    const stopWatch = watchHostRevocation(logical, (revoked) => revocations.push(revoked))
    let remote = new FakeSession('handshaking')
    const fallback = new MobileDirectFallback(logical, primary, remoteEndpoint, () => remote)
    try {
      await vi.advanceTimersByTimeAsync(0)
      remote.publishState('disconnected')
      await vi.advanceTimersByTimeAsync(0)
      remote = Object.assign(new FakeSession('handshaking'), {
        hasVerifiedPairingRejection: () => true
      })
      await vi.advanceTimersToNextTimerAsync()
      remote.publishState('reconnecting')
      remote.publishState('handshaking')
      remote.publishState('reconnecting')
      await vi.advanceTimersByTimeAsync(0)
      expect(revocations).toEqual([])
      remote.publishState('handshaking')
      remote.publishState('auth-failed')
      await vi.advanceTimersByTimeAsync(0)
      expect(revocations).toEqual([true])
      lan.publishState('connected')
      expect(revocations).toEqual([true, false])
    } finally {
      stopWatch()
      fallback.stop()
      logical.close()
    }
  })

  it.each([true, false])(
    'allows an unheld manual dial but pauses offline retries until reacquired (held on failure: %s)',
    async (heldOnFailure) => {
      vi.useFakeTimers()
      const logical = createStableLogicalRpcClient(new FakeSession('reconnecting'), 'lan')
      const gateway = new FakeSession('connected')
      let home = false
      const fallback = new MobileDirectFallback(logical, primary, remoteEndpoint, (endpoint) => {
        if (endpoint === tunnel) {
          return gateway
        }
        if (!home) {
          throw new Error('LAN unreachable')
        }
        return new FakeSession('connected')
      })
      try {
        fallback.setHeld(false)
        await vi.advanceTimersByTimeAsync(0)
        expect(logical.getActivePath()).toBe('fallback')

        fallback.setHeld(heldOnFailure)
        gateway.publishState('reconnecting')
        await vi.advanceTimersByTimeAsync(0)
        fallback.setHeld(false)
        home = true
        await vi.advanceTimersByTimeAsync(60_000)
        expect(logical.getState()).toBe('reconnecting')

        fallback.setHeld(true)
        await vi.advanceTimersByTimeAsync(0)
        expect(logical.getActivePath()).toBe('lan')
        expect(logical.getState()).toBe('connected')
      } finally {
        fallback.stop()
        logical.close()
      }
    }
  )

  it('keeps the remote connection when released before or during a LAN recheck', async () => {
    vi.useFakeTimers()
    const logical = createStableLogicalRpcClient(new FakeSession('connected'), 'fallback')
    let lan = new FakeSession('connected')
    const fallback = new MobileDirectFallback(logical, primary, remoteEndpoint, () => lan)
    try {
      fallback.setHeld(false)
      await vi.runOnlyPendingTimersAsync()
      expect(logical.getActivePath()).toBe('fallback')

      lan = new FakeSession('handshaking')
      fallback.setHeld(true)
      await vi.advanceTimersByTimeAsync(0)
      fallback.setHeld(false)
      lan.publishState('connected')
      await vi.advanceTimersByTimeAsync(0)
      expect(logical.getActivePath()).toBe('fallback')

      lan = new FakeSession('connected')
      fallback.onNetworkHint()
      await vi.runOnlyPendingTimersAsync()
      expect(logical.getActivePath()).toBe('fallback')
      expect(logical.getState()).toBe('connected')

      fallback.setHeld(true)
      await vi.advanceTimersByTimeAsync(0)
      expect(logical.getActivePath()).toBe('lan')
    } finally {
      fallback.stop()
      logical.close()
    }
  })

  it('starts with a gateway alone and only switches to an authenticated advertised LAN', async () => {
    vi.useFakeTimers()
    const remote = new FakeSession('handshaking')
    const logical = createStableLogicalRpcClient(remote, 'fallback')
    const lan = new FakeSession('handshaking')
    const directFallback = new MobileDirectFallback(logical, null, remoteEndpoint, (endpoint) => {
      if (endpoint === primary) {
        return lan
      }
      throw new Error('Unreachable interface')
    })
    const supervisor = new MobileEndpointSupervisor(
      logical,
      host.id,
      relay,
      dependencies({ directFallback, lastGoodPathWasDirectHere: async () => false })
    )
    try {
      await supervisor.start()
      await vi.advanceTimersByTimeAsync(1)
      remote.publishState('connected')
      directFallback.updateLanEndpoints([
        'ws://127.0.0.1:6768',
        'ws://100.101.1.2:6768',
        'wss://public.example.test/orca',
        'ws://10.0.0.1:6768',
        primary
      ])
      await vi.advanceTimersByTimeAsync(1)
      expect(logical.getActivePath()).toBe('fallback')
      expect(logical.getState()).toBe('connected')
      lan.publishState('connected')
      await vi.advanceTimersByTimeAsync(0)
      expect(logical.getActivePath()).toBe('lan')
      expect(logical.getGeneration()).toBe(2)
    } finally {
      directFallback.stop()
      supervisor.stop()
      logical.close()
    }
  })

  it('uses another advertised LAN if the active interface drops without a working gateway or Relay', async () => {
    vi.useFakeTimers()
    const active = new FakeSession('connected')
    const logical = createStableLogicalRpcClient(active, 'lan')
    const other = 'ws://10.0.0.9:6768'
    const directFallback = new MobileDirectFallback(
      logical,
      primary,
      remoteEndpoint,
      (endpoint) => {
        if (endpoint !== other) {
          throw new Error('Unreachable')
        }
        return new FakeSession('connected')
      }
    )
    try {
      directFallback.updateLanEndpoints([primary, other])
      active.publishState('reconnecting')
      await vi.advanceTimersByTimeAsync(1)
      expect(logical.getActivePath()).toBe('lan')
      expect(logical.getGeneration()).toBe(2)
      expect(logical.getState()).toBe('connected')
    } finally {
      directFallback.stop()
      logical.close()
    }
  })

  it('lets a recovering LAN win over a pending tunnel even when Relay has no head start delay', async () => {
    vi.useFakeTimers()
    const lan = new FakeSession('connecting')
    const remote = new FakeSession('handshaking')
    const logical = createStableLogicalRpcClient(lan, 'lan')
    const directFallback = new MobileDirectFallback(logical, primary, remoteEndpoint, () => remote)
    const supervisor = new MobileEndpointSupervisor(
      logical,
      host.id,
      relay,
      dependencies({
        directFallback,
        lastGoodPathWasDirectHere: async () => false
      })
    )
    try {
      await supervisor.start()
      await vi.advanceTimersByTimeAsync(5_000)
      expect(logical.getActivePath()).toBe('lan')
      remote.publishState('connected')
      lan.publishState('connected')
      await vi.advanceTimersByTimeAsync(0)
      expect(logical.getState()).toBe('connected')
      expect(logical.getGeneration()).toBe(1)
    } finally {
      directFallback.stop()
      supervisor.stop()
      logical.close()
    }
  })

  it('keeps a live tunnel until LAN authenticates again without requiring Relay', async () => {
    vi.useFakeTimers()
    const logical = createStableLogicalRpcClient(new FakeSession('reconnecting'), 'lan')
    const lan = new FakeSession('handshaking')
    const remote = new FakeSession('connected')
    const directFallback = new MobileDirectFallback(logical, primary, remoteEndpoint, (endpoint) =>
      endpoint === tunnel ? remote : lan
    )
    try {
      await vi.advanceTimersByTimeAsync(0)
      expect(logical.getActivePath()).toBe('fallback')
      directFallback.onNetworkMoved()
      await vi.advanceTimersByTimeAsync(0)
      remote.publishState('reconnecting')
      remote.publishState('connected')
      expect(logical.getState()).toBe('connected')
      expect(logical.getActivePath()).toBe('fallback')
      lan.publishState('connected')
      await vi.advanceTimersByTimeAsync(0)
      expect(logical.getActivePath()).toBe('lan')
      expect(logical.getGeneration()).toBe(3)
    } finally {
      directFallback.stop()
      logical.close()
    }
  })

  it('keeps gateway recovery eligible through transient socket failures during a handoff', async () => {
    vi.useFakeTimers()
    const lan = new FakeSession('connected')
    const logical = createStableLogicalRpcClient(lan, 'lan')
    const gateway = new FakeSession('connecting')
    const directFallback = new MobileDirectFallback(logical, primary, remoteEndpoint, () => gateway)
    const supervisor = new MobileEndpointSupervisor(
      logical,
      host.id,
      relay,
      dependencies({ directFallback })
    )
    try {
      await supervisor.start()
      lan.publishState('reconnecting')
      await vi.advanceTimersByTimeAsync(1)
      gateway.publishState('reconnecting')
      gateway.publishState('connecting')
      gateway.publishState('reconnecting')
      await vi.advanceTimersByTimeAsync(0)
      gateway.publishState('handshaking')
      gateway.publishState('connected')
      await vi.advanceTimersByTimeAsync(0)
      expect(logical.getActivePath()).toBe('fallback')
      expect(logical.getGeneration()).toBe(2)
    } finally {
      directFallback.stop()
      supervisor.stop()
      logical.close()
    }
  })

  it.each([
    { result: 'connected', path: 'fallback' },
    { result: 'disconnected', path: 'relay' }
  ] as const)(
    'discards an old-network Relay dial and uses $path when the new gateway is $result',
    async ({ result, path }) => {
      vi.useFakeTimers()
      let network: string | null = 'WIFI:192.168.1'
      const lan = new FakeSession('connected')
      const logical = createStableLogicalRpcClient(lan, 'lan')
      const oldGateway = new FakeSession('connecting')
      const oldRelay = new FakeRelaySession('handshaking')
      const gateway = new FakeSession('handshaking')
      const directFallback = new MobileDirectFallback(logical, primary, remoteEndpoint, () =>
        network ? oldGateway : gateway
      )
      const supervisor = new MobileEndpointSupervisor(
        logical,
        host.id,
        relay,
        dependencies({
          directFallback,
          readLocalNetwork: async () => network,
          openRelay: () => (network ? oldRelay : new FakeRelaySession('connected'))
        })
      )
      try {
        await supervisor.start()
        lan.publishState('reconnecting')
        await vi.advanceTimersByTimeAsync(1)
        oldGateway.publishState('disconnected')
        await vi.advanceTimersByTimeAsync(0)
        expect(logical.getPendingPath()).toBe('relay')
        lan.publishState('connecting')
        network = null
        supervisor.nudge('network-change')
        await vi.advanceTimersByTimeAsync(1)
        oldRelay.publishState('connected')
        await vi.advanceTimersByTimeAsync(0)
        expect(logical.getGeneration()).toBe(1)
        gateway.publishState(result)
        await vi.advanceTimersByTimeAsync(0)
        expect(logical.getState()).toBe('connected')
        expect(logical.getActivePath()).toBe(path)
        expect(logical.getGeneration()).toBe(2)
      } finally {
        directFallback.stop()
        supervisor.stop()
        logical.close()
      }
    }
  )

  it('keeps a healthy Relay over an equally fast gateway but takes an authenticated LAN immediately', async () => {
    vi.useFakeTimers()
    const logical = createStableLogicalRpcClient(new FakeSession('reconnecting'), 'lan')
    const remote = new FakeSession('handshaking')
    let network: string | null = null
    let home = false
    const directFallback = new MobileDirectFallback(
      logical,
      primary,
      remoteEndpoint,
      (endpoint) => {
        if (endpoint === tunnel) {
          return network ? new FakeSession('connected') : remote
        }
        if (home) {
          return new FakeSession('connected')
        }
        throw new Error('LAN unreachable')
      }
    )
    const supervisor = new MobileEndpointSupervisor(
      logical,
      host.id,
      relay,
      dependencies({
        directFallback,
        readLocalNetwork: async () => network
      })
    )
    try {
      await supervisor.start()
      await vi.advanceTimersByTimeAsync(1)
      expect(logical.getGeneration()).toBe(1)
      remote.publishState('disconnected')
      await vi.advanceTimersByTimeAsync(0)
      expect(logical.getActivePath()).toBe('relay')
      network = 'WIFI:10.0.0'
      supervisor.nudge('network-change')
      await vi.advanceTimersByTimeAsync(1)
      expect(logical.getActivePath()).toBe('relay')
      home = true
      network = 'WIFI:192.168.1'
      supervisor.nudge('network-change')
      await vi.advanceTimersByTimeAsync(1)
      expect(logical.getActivePath()).toBe('lan')
      expect(logical.getGeneration()).toBe(3)
    } finally {
      directFallback.stop()
      supervisor.stop()
      logical.close()
    }
  })

  it('tries both direct routes before replacing a suspended Relay and discards a background probe', async () => {
    vi.useFakeTimers()
    const logical = createStableLogicalRpcClient(new FakeSession('connected'), 'relay')
    const remote = new FakeSession('handshaking')
    const lan = new FakeSession('handshaking')
    const directFallback = new MobileDirectFallback(logical, primary, remoteEndpoint, (endpoint) =>
      endpoint === tunnel ? remote : lan
    )
    const supervisor = new MobileEndpointSupervisor(
      logical,
      host.id,
      relay,
      dependencies({ directFallback })
    )
    try {
      await supervisor.start()
      logical.suspendActiveSession()
      await vi.advanceTimersByTimeAsync(1)
      lan.publishState('disconnected')
      await vi.advanceTimersByTimeAsync(0)
      expect(logical.getGeneration()).toBe(1)
      supervisor.setForeground(false)
      remote.publishState('connected')
      await vi.advanceTimersByTimeAsync(0)
      expect(logical.getState()).toBe('disconnected')
      expect(logical.getGeneration()).toBe(1)
      lan.publishState('connected')
      supervisor.setForeground(true)
      await vi.advanceTimersByTimeAsync(1)
      expect(logical.getActivePath()).toBe('lan')
      expect(logical.getGeneration()).toBe(2)
    } finally {
      directFallback.stop()
      supervisor.stop()
      logical.close()
    }
  })
})
