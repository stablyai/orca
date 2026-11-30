import { afterEach, describe, expect, it, vi } from 'vitest'
import { MobileEndpointSupervisor } from './mobile-endpoint-supervisor'
import type { MobileEndpointSupervisorDependencies } from './mobile-endpoint-supervisor-contract'
import {
  FakeLogicalClient,
  FakeRelaySession,
  dependencies,
  host,
  relay
} from './mobile-endpoint-supervisor-test-fakes'

vi.mock('../../host-credentials/pairing-keychain', () => ({
  deletePairingKeychainItem: vi.fn(),
  readPairingKeychainItem: vi.fn(),
  writePairingKeychainItem: vi.fn()
}))
vi.mock('react-native', () => ({ Platform: { OS: 'ios' } }))

type OpenRelayFn = MobileEndpointSupervisorDependencies['openRelay']

describe('direct-grace head start across network changes', () => {
  afterEach(() => vi.useRealTimers())

  it('races Relay at t=0 after leaving home Wi-Fi for cellular mid-session', async () => {
    vi.useFakeTimers()
    let localNetwork: string | null = 'WIFI:192.168.5'
    let directHere = true
    const openRelay = vi.fn<OpenRelayFn>(() => new FakeRelaySession('connected'))
    const recordGoodPath = vi.fn(async () => {})
    const logical = new FakeLogicalClient('connected', 'lan')
    const supervisor = new MobileEndpointSupervisor(
      logical,
      host.id,
      relay,
      dependencies({
        openRelay,
        recordGoodPath,
        readLocalNetwork: vi.fn(async () => localNetwork),
        lastGoodPathWasDirectHere: vi.fn(async () => directHere)
      })
    )
    try {
      await supervisor.start()
      await vi.advanceTimersByTimeAsync(0)
      expect(recordGoodPath).toHaveBeenCalledTimes(1)

      // Move off Wi-Fi onto cellular while the stale LAN socket still reports connected.
      localNetwork = null
      directHere = false
      supervisor.nudge('network-change')
      await vi.advanceTimersByTimeAsync(0)

      expect(openRelay).not.toHaveBeenCalled()
      expect(recordGoodPath).toHaveBeenCalledTimes(1)

      // Once the dead LAN socket drops and starts redialing, Relay must race without the 2.5 s head start.
      logical.publishState('connecting')
      await vi.advanceTimersByTimeAsync(0)

      expect(openRelay).toHaveBeenCalledTimes(1)
      expect(logical.getActivePath()).toBe('relay')
      expect(logical.getState()).toBe('connected')
    } finally {
      supervisor.stop()
    }
  })

  it('shortens an already-armed 2.5 s head start when app-resume discovers cellular', async () => {
    vi.useFakeTimers()
    let localNetwork: string | null = 'WIFI:192.168.5'
    let directHere = true
    const openRelay = vi.fn<OpenRelayFn>(() => new FakeRelaySession('connected'))
    const logical = new FakeLogicalClient('connected', 'lan')
    const supervisor = new MobileEndpointSupervisor(
      logical,
      host.id,
      relay,
      dependencies({
        openRelay,
        readLocalNetwork: vi.fn(async () => localNetwork),
        lastGoodPathWasDirectHere: vi.fn(async () => directHere)
      })
    )
    try {
      await supervisor.start()
      await vi.advanceTimersByTimeAsync(0)

      // Leave home Wi-Fi while backgrounded; the direct client is already redialing the dead LAN address on resume.
      supervisor.setForeground(false)
      logical.publishState('connecting')
      localNetwork = null
      directHere = false

      // AppState foregrounding arms the grace timer before app-resume finishes reading the new network.
      supervisor.setForeground(true)
      supervisor.nudge('app-resume')
      await vi.advanceTimersByTimeAsync(0)

      expect(openRelay).toHaveBeenCalledTimes(1)
      expect(logical.getActivePath()).toBe('relay')
      expect(logical.getState()).toBe('connected')
    } finally {
      supervisor.stop()
    }
  })

  it('drops the 2.5 s head start when moving from home Wi-Fi to a different Wi-Fi subnet', async () => {
    vi.useFakeTimers()
    let localNetwork: string | null = 'WIFI:192.168.5'
    let directHere = true
    const openRelay = vi.fn<OpenRelayFn>(() => new FakeRelaySession('connected'))
    const logical = new FakeLogicalClient('connected', 'lan')
    const supervisor = new MobileEndpointSupervisor(
      logical,
      host.id,
      relay,
      dependencies({
        openRelay,
        readLocalNetwork: vi.fn(async () => localNetwork),
        lastGoodPathWasDirectHere: vi.fn(async () => directHere)
      })
    )
    try {
      await supervisor.start()
      await vi.advanceTimersByTimeAsync(0)

      localNetwork = 'WIFI:10.0.1'
      directHere = false
      supervisor.nudge('network-change')
      await vi.advanceTimersByTimeAsync(0)

      logical.publishState('connecting')
      await vi.advanceTimersByTimeAsync(0)

      expect(openRelay).toHaveBeenCalledTimes(1)
      expect(logical.getActivePath()).toBe('relay')
      expect(logical.getState()).toBe('connected')
    } finally {
      supervisor.stop()
    }
  })

  it('restores the 2.5 s head start when moving from cellular back onto home Wi-Fi', async () => {
    vi.useFakeTimers()
    let localNetwork: string | null = null
    let directHere = false
    let relayAvailable = false
    const openRelay = vi.fn<OpenRelayFn>(() =>
      relayAvailable
        ? new FakeRelaySession('connected')
        : new FakeRelaySession('disconnected', new Error('relay offline'))
    )
    const logical = new FakeLogicalClient('connecting', 'lan')
    const supervisor = new MobileEndpointSupervisor(
      logical,
      host.id,
      relay,
      dependencies({
        openRelay,
        readLocalNetwork: vi.fn(async () => localNetwork),
        lastGoodPathWasDirectHere: vi.fn(async () => directHere)
      })
    )
    try {
      await supervisor.start()
      await vi.advanceTimersByTimeAsync(0)
      const cellularDials = openRelay.mock.calls.length
      expect(cellularDials).toBeGreaterThanOrEqual(1)

      // Move back onto home Wi-Fi where direct was last good, and wait out the prior relay cooldown.
      relayAvailable = true
      localNetwork = 'WIFI:192.168.5'
      directHere = true
      supervisor.nudge('network-change')
      await vi.advanceTimersByTimeAsync(10_000)
      expect(openRelay).toHaveBeenCalledTimes(cellularDials)

      // A fresh direct dial on home Wi-Fi must get its 2.5 s head start instead of dialing Relay at t=0.
      logical.publishState('connecting')
      await vi.advanceTimersByTimeAsync(2_499)
      expect(openRelay).toHaveBeenCalledTimes(cellularDials)

      await vi.advanceTimersByTimeAsync(1)
      expect(openRelay).toHaveBeenCalledTimes(cellularDials + 1)
    } finally {
      supervisor.stop()
    }
  })

  it('keeps a newer connection head start over a stale in-flight network refresh read', async () => {
    vi.useFakeTimers()
    let localNetwork: string | null = 'WIFI:192.168.5'
    let resolveDeferred: (value: boolean) => void = () => {}
    const lastGoodPathWasDirectHere = vi
      .fn<() => Promise<boolean>>()
      .mockImplementationOnce(() => new Promise<boolean>((resolve) => (resolveDeferred = resolve)))
    const openRelay = vi.fn<OpenRelayFn>(() => new FakeRelaySession('connected'))
    const logical = new FakeLogicalClient('connected', 'lan')
    const supervisor = new MobileEndpointSupervisor(
      logical,
      host.id,
      relay,
      dependencies({
        openRelay,
        readLocalNetwork: vi.fn(async () => localNetwork),
        lastGoodPathWasDirectHere
      })
    )
    try {
      await supervisor.start()
      await vi.advanceTimersByTimeAsync(0)

      // Network change begins an async path-memory read.
      localNetwork = null
      supervisor.nudge('network-change')
      await vi.advanceTimersByTimeAsync(0)
      expect(lastGoodPathWasDirectHere).toHaveBeenCalledTimes(1)

      // A direct connection completes before the stale read settles, then drops and starts redialing.
      logical.publishState('connected')
      resolveDeferred(false)
      await vi.advanceTimersByTimeAsync(0)

      logical.publishState('connecting')
      await vi.advanceTimersByTimeAsync(2_499)
      expect(openRelay).not.toHaveBeenCalled()

      await vi.advanceTimersByTimeAsync(1)
      expect(openRelay).toHaveBeenCalledTimes(1)
    } finally {
      supervisor.stop()
    }
  })

  it('widens an armed 0 ms timer back to 2.5 s when app-resume discovers home Wi-Fi', async () => {
    vi.useFakeTimers()
    let localNetwork: string | null = null
    let directHere = false
    let relayAvailable = false
    const openRelay = vi.fn<OpenRelayFn>(() =>
      relayAvailable
        ? new FakeRelaySession('connected')
        : new FakeRelaySession('disconnected', new Error('relay offline'))
    )
    const logical = new FakeLogicalClient('connecting', 'lan')
    const supervisor = new MobileEndpointSupervisor(
      logical,
      host.id,
      relay,
      dependencies({
        openRelay,
        readLocalNetwork: vi.fn(async () => localNetwork),
        lastGoodPathWasDirectHere: vi.fn(async () => directHere)
      })
    )
    try {
      await supervisor.start()
      await vi.advanceTimersByTimeAsync(0)
      const cellularDials = openRelay.mock.calls.length
      expect(cellularDials).toBeGreaterThanOrEqual(1)

      // Background on cellular, return home to Wi-Fi, and let cooldown clear while backgrounded.
      supervisor.setForeground(false)
      relayAvailable = true
      localNetwork = 'WIFI:192.168.5'
      directHere = true
      await vi.advanceTimersByTimeAsync(10_000)

      // Foregrounding arms a 0 ms timer from stale cellular state; app-resume refreshes before timers fire.
      supervisor.setForeground(true)
      supervisor.nudge('app-resume')
      for (let i = 0; i < 6; i += 1) {
        await Promise.resolve()
      }

      await vi.advanceTimersByTimeAsync(2_499)
      expect(openRelay).toHaveBeenCalledTimes(cellularDials)

      await vi.advanceTimersByTimeAsync(1)
      expect(openRelay).toHaveBeenCalledTimes(cellularDials + 1)
    } finally {
      supervisor.stop()
    }
  })

  it('waits for an in-flight recordGoodPath write before refreshing on network change', async () => {
    vi.useFakeTimers()
    let localNetwork: string | null = 'WIFI:192.168.5'
    let persistedDirect = false
    let finishWrite: () => void = () => {}
    const recordGoodPath = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finishWrite = () => {
            persistedDirect = true
            resolve()
          }
        })
    )
    const lastGoodPathWasDirectHere = vi.fn(async () => persistedDirect)
    const openRelay = vi.fn<OpenRelayFn>(() => new FakeRelaySession('connected'))
    const logical = new FakeLogicalClient('connected', 'lan')
    const supervisor = new MobileEndpointSupervisor(
      logical,
      host.id,
      relay,
      dependencies({
        openRelay,
        recordGoodPath,
        readLocalNetwork: vi.fn(async () => localNetwork),
        lastGoodPathWasDirectHere
      })
    )
    try {
      await supervisor.start()
      await vi.advanceTimersByTimeAsync(0)
      expect(recordGoodPath).toHaveBeenCalledTimes(1)

      // A refresh overlaps the pending write from onConnected() and must not read before the write settles.
      localNetwork = 'WIFI:192.168.6'
      supervisor.nudge('network-change')
      await vi.advanceTimersByTimeAsync(0)
      expect(lastGoodPathWasDirectHere).not.toHaveBeenCalled()

      finishWrite()
      await vi.advanceTimersByTimeAsync(0)
      expect(lastGoodPathWasDirectHere).toHaveBeenCalledTimes(1)

      // The refreshed direct head start kept the persisted true value instead of the pre-write false.
      logical.publishState('connecting')
      await vi.advanceTimersByTimeAsync(2_499)
      expect(openRelay).not.toHaveBeenCalled()

      await vi.advanceTimersByTimeAsync(1)
      expect(openRelay).toHaveBeenCalledTimes(1)
    } finally {
      supervisor.stop()
    }
  })
})
