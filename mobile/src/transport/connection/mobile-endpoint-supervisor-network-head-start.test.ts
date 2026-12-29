import { afterEach, describe, expect, it, vi } from 'vitest'
import { MobileEndpointSupervisor } from './mobile-endpoint-supervisor'
import { DIRECT_DIAL_GRACE_MS } from '../relay/mobile-relay-direct-grace-timer'
import type { MobileEndpointSupervisorDependencies } from './mobile-endpoint-supervisor-contract'
import type { ConnectionState } from './connection-state'
import type { MobileConnectionPath } from './stable-logical-rpc-client'
import {
  FakeLogicalClient,
  FakeRelaySession,
  FakeSession,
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
    openDirect?: MobileEndpointSupervisorDependencies['openDirect']
    readLocalNetwork?: MobileEndpointSupervisorDependencies['readLocalNetwork']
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
  const openDirect = vi.fn(options.openDirect ?? (() => new FakeSession('connected')))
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
      openDirect,
      recordGoodPath,
      readLocalNetwork: vi.fn(options.readLocalNetwork ?? (async () => localNetwork)),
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
      await vi.advanceTimersByTimeAsync(DIRECT_DIAL_GRACE_MS - 1)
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
      await vi.advanceTimersByTimeAsync(DIRECT_DIAL_GRACE_MS - 1)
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
    const home = createHarness({
      hostId: 'host-home',
      localNetwork: 'WIFI:192.168.5',
      directHere: true,
      recordGoodPath: () => new Promise<void>((resolve) => (finishWrite = resolve))
    })
    const office = createHarness({
      hostId: 'host-office',
      localNetwork: 'WIFI:192.168.5',
      directHere: false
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

      // Meanwhile office switches onto its own LAN and gets its direct head start independently.
      office.setNetwork('WIFI:10.0.1', true)
      office.supervisor.nudge('network-change')
      await vi.advanceTimersByTimeAsync(10_000)
      expect(office.logical.getActivePath()).toBe('lan')

      office.logical.publishState('connecting')
      await vi.advanceTimersByTimeAsync(DIRECT_DIAL_GRACE_MS - 1)
      expect(office.logical.getActivePath()).toBe('lan')
      await vi.advanceTimersByTimeAsync(1)
      expect(office.logical.getActivePath()).toBe('relay')
    } finally {
      home.supervisor.stop()
      office.supervisor.stop()
    }
  })

  it('keeps a Wi-Fi arrival whose network read settles in the background', async () => {
    vi.useFakeTimers()
    let readNetwork: () => Promise<string | null> = async () => null
    let nextDirect: 'connecting' | 'connected' = 'connecting'
    let directSession = new FakeSession('connecting')
    const h = createHarness({
      initialPath: 'relay',
      initialState: 'connected',
      localNetwork: null,
      directHere: false,
      readLocalNetwork: () => readNetwork(),
      openDirect: () => {
        directSession = new FakeSession(nextDirect)
        return directSession
      }
    })
    try {
      await h.supervisor.start()
      await vi.advanceTimersByTimeAsync(15_000)
      // The first 15 s probe fails, arming the direct-path failure cooldown.
      directSession.publishState('disconnected')
      await vi.advanceTimersByTimeAsync(0)

      let settleRead: (network: string | null) => void = () => {}
      readNetwork = () => new Promise((resolve) => (settleRead = resolve))
      h.supervisor.nudge('network-change')
      await vi.advanceTimersByTimeAsync(0)
      h.supervisor.setForeground(false)
      settleRead('WIFI:192.168.5')
      await vi.advanceTimersByTimeAsync(0)

      readNetwork = async () => 'WIFI:192.168.5'
      nextDirect = 'connected'
      // Relay answers slower than LAN, so a direct probe can confirm the faster path.
      h.logical.sendRequest.mockImplementation(async () => {
        // ast-grep-ignore: test-no-real-time-wait -- fake timers drive this 100 ms Relay round trip.
        await new Promise((resolve) => setTimeout(resolve, 100))
        return { id: 'rpc-1', ok: true, result: {}, _meta: { runtimeId: 'runtime-1' } }
      })
      h.supervisor.setForeground(true)
      // The failure cooldown still has ~45 s left here, so only a replayed arrival reaches LAN.
      await vi.advanceTimersByTimeAsync(15_000)
      expect(h.logical.getActivePath()).toBe('lan')
    } finally {
      h.supervisor.stop()
    }
  })
})
