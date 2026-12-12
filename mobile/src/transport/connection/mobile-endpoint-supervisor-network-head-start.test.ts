import { afterEach, describe, expect, it, vi } from 'vitest'
import { MobileEndpointSupervisor } from './mobile-endpoint-supervisor'
import type { MobileEndpointSupervisorDependencies } from './mobile-endpoint-supervisor-contract'
import type { ConnectionState } from './connection-state'
import type { MobileConnectionPath } from './stable-logical-rpc-client'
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

function createHarness(
  options: {
    hostId?: string
    initialState?: ConnectionState
    initialPath?: MobileConnectionPath
    localNetwork?: string | null
    directHere?: boolean
    openRelay?: OpenRelayFn
    recordGoodPath?: MobileEndpointSupervisorDependencies['recordGoodPath']
    lastGoodPathWasDirectHere?: MobileEndpointSupervisorDependencies['lastGoodPathWasDirectHere']
  } = {}
) {
  let localNetwork: string | null =
    options.localNetwork !== undefined ? options.localNetwork : 'WIFI:192.168.5'
  let directHere = options.directHere ?? true
  const openRelay = vi.fn<OpenRelayFn>(
    options.openRelay ?? (() => new FakeRelaySession('connected'))
  )
  const recordGoodPath = vi.fn(options.recordGoodPath ?? (async () => {}))
  const lastGoodPathWasDirectHere = vi.fn(
    options.lastGoodPathWasDirectHere ?? (async () => directHere)
  )
  const logical = new FakeLogicalClient(
    options.initialState ?? 'connected',
    options.initialPath ?? 'lan'
  )
  const supervisor = new MobileEndpointSupervisor(
    logical,
    options.hostId ?? host.id,
    relay,
    dependencies({
      openRelay,
      recordGoodPath,
      readLocalNetwork: vi.fn(async () => localNetwork),
      lastGoodPathWasDirectHere
    })
  )
  return {
    logical,
    supervisor,
    openRelay,
    recordGoodPath,
    lastGoodPathWasDirectHere,
    setNetwork(nextLocal: string | null, nextDirectHere: boolean) {
      localNetwork = nextLocal
      directHere = nextDirectHere
    }
  }
}

describe('direct-grace head start across network changes', () => {
  afterEach(() => vi.useRealTimers())

  it('does not let a Relay hedge overtake a direct round or a pin, then recovers when released', async () => {
    vi.useFakeTimers()
    const h = createHarness({ initialState: 'connecting', localNetwork: null, directHere: false })
    let held = true
    Object.assign(h.logical, { holdsRelayForRoutes: () => held })
    try {
      await h.supervisor.start()
      h.logical.publishState('reconnecting')
      h.supervisor.nudge('network-change')
      await vi.advanceTimersByTimeAsync(10_000)
      expect(h.openRelay).not.toHaveBeenCalled()
      held = false
      h.logical.publishState('connecting')
      h.logical.publishState('reconnecting')
      await vi.advanceTimersByTimeAsync(3_000)
      expect(h.openRelay).toHaveBeenCalledTimes(1)
      expect(h.logical.getActivePath()).toBe('relay')
    } finally {
      h.supervisor.stop()
    }
  })

  it('races Relay at t=0 after leaving home Wi-Fi mid-session without poisoning path memory', async () => {
    vi.useFakeTimers()
    const h = createHarness()
    try {
      await h.supervisor.start()
      await vi.advanceTimersByTimeAsync(0)
      expect(h.recordGoodPath).toHaveBeenCalledTimes(1)

      // Half-open LAN socket still reads connected while the phone moves to cellular.
      h.setNetwork(null, false)
      h.supervisor.nudge('network-change')
      await vi.advanceTimersByTimeAsync(0)
      expect(h.openRelay).not.toHaveBeenCalled()
      expect(h.recordGoodPath).toHaveBeenCalledTimes(1)

      h.logical.publishState('connecting')
      await vi.advanceTimersByTimeAsync(0)
      expect(h.openRelay).toHaveBeenCalledTimes(1)
      expect(h.logical.getActivePath()).toBe('relay')
      expect(h.logical.getState()).toBe('connected')
    } finally {
      h.supervisor.stop()
    }
  })

  it('shortens an already-armed 2.5 s timer to 0 ms on foreground return without double-dialing', async () => {
    vi.useFakeTimers()
    const h = createHarness()
    try {
      await h.supervisor.start()
      await vi.advanceTimersByTimeAsync(0)

      // Background on home Wi-Fi, leave for cellular, then return (Control Center or app-resume).
      h.supervisor.setForeground(false)
      h.logical.publishState('connecting')
      h.setNetwork(null, false)

      // setForeground(true) arms the stale 2.5 s timer; foreground return checks the network even without app-resume.
      h.supervisor.setForeground(true)
      h.supervisor.nudge('app-resume')
      await vi.advanceTimersByTimeAsync(0)

      expect(h.openRelay).toHaveBeenCalledTimes(1)
      expect(h.logical.getActivePath()).toBe('relay')

      await vi.advanceTimersByTimeAsync(3_000)
      expect(h.openRelay).toHaveBeenCalledTimes(1)
    } finally {
      h.supervisor.stop()
    }
  })

  it('drops the 2.5 s head start on non-LAN transitions such as Android VPN-on-cellular to cellular', async () => {
    vi.useFakeTimers()
    const h = createHarness({ localNetwork: null, directHere: true })
    try {
      await h.supervisor.start()
      await vi.advanceTimersByTimeAsync(0)

      // Local /24 stays null across VPN -> cellular, while path memory now reports false.
      h.setNetwork(null, false)
      h.supervisor.nudge('network-change')
      await vi.advanceTimersByTimeAsync(0)

      h.logical.publishState('connecting')
      await vi.advanceTimersByTimeAsync(0)
      expect(h.openRelay).toHaveBeenCalledTimes(1)
      expect(h.logical.getActivePath()).toBe('relay')
    } finally {
      h.supervisor.stop()
    }
  })

  it('restores the 2.5 s head start on home Wi-Fi without tearing down a healthy Relay session', async () => {
    vi.useFakeTimers()
    let relayAvailable = false
    const h = createHarness({
      initialState: 'connecting',
      localNetwork: null,
      directHere: false,
      openRelay: () =>
        relayAvailable
          ? new FakeRelaySession('connected')
          : new FakeRelaySession('disconnected', new Error('relay offline'))
    })
    try {
      await h.supervisor.start()
      await vi.advanceTimersByTimeAsync(0)
      const cellularDials = h.openRelay.mock.calls.length
      expect(cellularDials).toBeGreaterThanOrEqual(1)

      // Returning home restores the 2.5 s head start for future direct dials.
      relayAvailable = true
      h.setNetwork('WIFI:192.168.5', true)
      h.supervisor.nudge('network-change')
      await vi.advanceTimersByTimeAsync(10_000)
      expect(h.openRelay).toHaveBeenCalledTimes(cellularDials)

      h.logical.publishState('connecting')
      await vi.advanceTimersByTimeAsync(2_499)
      expect(h.openRelay).toHaveBeenCalledTimes(cellularDials)

      await vi.advanceTimersByTimeAsync(1)
      expect(h.openRelay).toHaveBeenCalledTimes(cellularDials + 1)
      expect(h.logical.getActivePath()).toBe('relay')
      expect(h.logical.getState()).toBe('connected')

      // Staying connected over Relay while switching networks never tears down the healthy Relay session.
      h.setNetwork('WIFI:10.0.1', false)
      h.supervisor.nudge('network-change')
      await vi.advanceTimersByTimeAsync(0)
      expect(h.logical.getActivePath()).toBe('relay')
      expect(h.logical.getState()).toBe('connected')
    } finally {
      h.supervisor.stop()
    }
  })

  it('ignores out-of-order stale reads across rapid network flips and newer connections', async () => {
    vi.useFakeTimers()
    const resolvers: ((value: boolean) => void)[] = []
    const h = createHarness({
      lastGoodPathWasDirectHere: () =>
        new Promise<boolean>((resolve) => {
          resolvers.push(resolve)
        })
    })
    try {
      await h.supervisor.start()
      await vi.advanceTimersByTimeAsync(0)

      // Flip Wi-Fi -> cellular (read 0) -> home Wi-Fi (read 1); read 1 settles before stale read 0.
      h.setNetwork(null, false)
      h.supervisor.nudge('network-change')
      await vi.advanceTimersByTimeAsync(0)
      h.setNetwork('WIFI:192.168.5', true)
      h.supervisor.nudge('network-change')
      await vi.advanceTimersByTimeAsync(0)
      expect(resolvers).toHaveLength(2)

      resolvers[1](true)
      resolvers[0](false)
      await vi.advanceTimersByTimeAsync(0)

      // A newer connection also invalidates an in-flight read.
      h.setNetwork('WIFI:10.0.1', false)
      h.supervisor.nudge('network-change')
      await vi.advanceTimersByTimeAsync(0)
      expect(resolvers).toHaveLength(3)
      h.logical.publishState('connected')
      resolvers[2](false)
      await vi.advanceTimersByTimeAsync(0)

      h.logical.publishState('connecting')
      await vi.advanceTimersByTimeAsync(2_499)
      expect(h.openRelay).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(1)
      expect(h.openRelay).toHaveBeenCalledTimes(1)
    } finally {
      h.supervisor.stop()
    }
  })

  it('serializes path writes and blocks refreshes from racing ahead of the latest write', async () => {
    vi.useFakeTimers()
    const startedPaths: string[] = []
    const finishWrites: (() => void)[] = []
    let persistedPath = 'relay'
    const h = createHarness({
      recordGoodPath: (_hostId, path) => {
        startedPaths.push(path)
        return new Promise<void>((resolve) => {
          finishWrites.push(() => {
            persistedPath = path
            resolve()
          })
        })
      },
      lastGoodPathWasDirectHere: async () => persistedPath === 'direct'
    })
    try {
      await h.supervisor.start()
      await vi.advanceTimersByTimeAsync(0)
      expect(startedPaths).toEqual(['direct'])

      // Second connection queues behind the first write; refresh waits until both settle.
      h.logical.publishState('connected')
      h.setNetwork('WIFI:192.168.6', true)
      h.supervisor.nudge('network-change')
      await vi.advanceTimersByTimeAsync(0)
      expect(startedPaths).toEqual(['direct'])
      expect(h.lastGoodPathWasDirectHere).not.toHaveBeenCalled()

      finishWrites[0]()
      await vi.advanceTimersByTimeAsync(0)
      expect(startedPaths).toEqual(['direct', 'direct'])
      expect(h.lastGoodPathWasDirectHere).not.toHaveBeenCalled()

      finishWrites[1]()
      await vi.advanceTimersByTimeAsync(0)
      expect(h.lastGoodPathWasDirectHere).toHaveBeenCalledTimes(1)

      h.logical.publishState('connecting')
      await vi.advanceTimersByTimeAsync(2_499)
      expect(h.openRelay).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(1)
      expect(h.openRelay).toHaveBeenCalledTimes(1)
    } finally {
      h.supervisor.stop()
    }
  })

  it('prevents post-stop reads or relay dials and isolates multiple hosts', async () => {
    vi.useFakeTimers()
    let finishWrite: () => void = () => {}
    let officeRelayAvailable = false
    const home = createHarness({
      hostId: 'host-home',
      localNetwork: 'WIFI:192.168.5',
      directHere: true,
      recordGoodPath: () => new Promise<void>((resolve) => (finishWrite = resolve))
    })
    const office = createHarness({
      hostId: 'host-office',
      initialState: 'connecting',
      localNetwork: 'WIFI:192.168.5',
      directHere: false,
      openRelay: () =>
        officeRelayAvailable
          ? new FakeRelaySession('connected')
          : new FakeRelaySession('disconnected', new Error('relay offline'))
    })
    try {
      await Promise.all([home.supervisor.start(), office.supervisor.start()])
      await vi.advanceTimersByTimeAsync(0)

      // Stop home while its write + refresh are in flight: stopping prevents any subsequent read or dial.
      home.setNetwork('WIFI:10.0.1', false)
      home.supervisor.nudge('network-change')
      await vi.advanceTimersByTimeAsync(0)
      home.supervisor.stop()
      finishWrite()
      await vi.advanceTimersByTimeAsync(3_000)
      expect(home.lastGoodPathWasDirectHere).not.toHaveBeenCalled()
      expect(home.openRelay).not.toHaveBeenCalled()

      // Meanwhile office switches onto its own LAN and gets its 2.5 s head start independently.
      const officeInitialDials = office.openRelay.mock.calls.length
      officeRelayAvailable = true
      office.setNetwork('WIFI:10.0.1', true)
      office.supervisor.nudge('network-change')
      await vi.advanceTimersByTimeAsync(10_000)
      expect(office.openRelay).toHaveBeenCalledTimes(officeInitialDials)

      office.logical.publishState('connecting')
      await vi.advanceTimersByTimeAsync(2_499)
      expect(office.openRelay).toHaveBeenCalledTimes(officeInitialDials)
      await vi.advanceTimersByTimeAsync(1)
      expect(office.openRelay).toHaveBeenCalledTimes(officeInitialDials + 1)
    } finally {
      home.supervisor.stop()
      office.supervisor.stop()
    }
  })
})

describe('LAN preference on the network where LAN last worked', () => {
  afterEach(() => vi.useRealTimers())

  it('holds Relay while a dropped LAN socket redials, and dials it only once the head start runs out', async () => {
    vi.useFakeTimers()
    const h = createHarness()
    try {
      await h.supervisor.start()
      await vi.advanceTimersByTimeAsync(0)

      h.logical.publishState('reconnecting')
      await vi.advanceTimersByTimeAsync(2_499)
      expect(h.openRelay).not.toHaveBeenCalled()
      h.logical.publishState('connected')
      await vi.advanceTimersByTimeAsync(10_000)
      expect(h.openRelay).not.toHaveBeenCalled()
      expect(h.logical.getActivePath()).toBe('lan')

      h.logical.publishState('reconnecting')
      await vi.advanceTimersByTimeAsync(2_500)
      expect(h.openRelay).toHaveBeenCalledTimes(1)
      expect(h.logical.getActivePath()).toBe('relay')
    } finally {
      h.supervisor.stop()
    }
  })

  it('resumes a suspended Relay over LAN once a return probe saw LAN answer', async () => {
    vi.useFakeTimers()
    const h = createHarness()
    try {
      await h.supervisor.start()
      await vi.advanceTimersByTimeAsync(0)
      h.logical.publishState('reconnecting')
      await vi.advanceTimersByTimeAsync(2_500)
      expect(h.logical.getActivePath()).toBe('relay')

      // The first return probe answers inside the dwell, so Relay stays until the app leaves.
      await vi.advanceTimersByTimeAsync(20_000)
      expect(h.logical.getActivePath()).toBe('relay')
      h.supervisor.setForeground(false)
      await vi.advanceTimersByTimeAsync(40_000)
      expect(h.logical.getState()).toBe('disconnected')

      const relayDials = h.openRelay.mock.calls.length
      h.supervisor.setForeground(true)
      h.supervisor.nudge('app-resume')
      await vi.advanceTimersByTimeAsync(0)
      expect(h.logical.getActivePath()).toBe('lan')
      expect(h.logical.getState()).toBe('connected')
      await vi.advanceTimersByTimeAsync(5_000)
      expect(h.openRelay).toHaveBeenCalledTimes(relayDials)
    } finally {
      h.supervisor.stop()
    }
  })
})
