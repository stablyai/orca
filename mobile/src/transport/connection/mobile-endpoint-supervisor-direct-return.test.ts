import { afterEach, describe, expect, it, vi } from 'vitest'
import { MobileEndpointSupervisor } from './mobile-endpoint-supervisor'
import {
  FakeLogicalClient,
  FakeSession,
  dependencies,
  host,
  relay
} from './mobile-endpoint-supervisor-test-fakes'
import type { RpcResponse } from '../rpc/rpc-wire-types'

vi.mock('../../host-credentials/pairing-keychain', () => ({
  deletePairingKeychainItem: vi.fn(),
  readPairingKeychainItem: vi.fn(),
  writePairingKeychainItem: vi.fn()
}))
vi.mock('react-native', () => ({ Platform: { OS: 'ios' } }))

const statusReply: RpcResponse = {
  id: 'rpc-1',
  ok: true,
  result: {},
  _meta: { runtimeId: 'runtime-1' }
}

function answerAfter(session: FakeSession, ms: number): void {
  session.sendRequest.mockImplementation(
    // ast-grep-ignore: test-no-real-time-wait -- models path latency; every suite runs it under fake timers
    () => new Promise((resolve) => setTimeout(() => resolve(statusReply), ms))
  )
}

function startOnLiveRelay(relayMs: number, directMs: number) {
  const logical = new FakeLogicalClient('connected', 'relay')
  answerAfter(logical, relayMs)
  const openDirect = vi.fn(() => {
    const session = new FakeSession('connected')
    answerAfter(session, directMs)
    return session
  })
  const supervisor = new MobileEndpointSupervisor(
    logical,
    host.id,
    relay,
    dependencies({ openDirect })
  )
  return { logical, supervisor, openDirect }
}

describe('returning from a live Relay to a reachable LAN', () => {
  afterEach(() => vi.useRealTimers())

  it('does not suppress healthy direct routes after a discarded slow sample', async () => {
    vi.useFakeTimers()
    const logical = new FakeLogicalClient('connected', 'relay')
    answerAfter(logical, 80)
    let revision = 0
    const supervisor = new MobileEndpointSupervisor(
      logical,
      host.id,
      relay,
      dependencies({
        openDirectRoutes: async () => {
          const selected = revision
          const session = new FakeSession('connected')
          answerAfter(session, selected === 0 ? 500 : 5)
          return { session, isCurrent: () => selected === revision }
        }
      })
    )
    try {
      await supervisor.start()
      await vi.advanceTimersByTimeAsync(15_200)
      revision++
      await vi.advanceTimersByTimeAsync(40_000)
      expect(logical.getActivePath()).toBe('lan')
    } finally {
      supervisor.stop()
    }
  })

  it('moves to LAN after three consecutive clearly faster probes, not after one', async () => {
    vi.useFakeTimers()
    const { logical, supervisor, openDirect } = startOnLiveRelay(80, 5)
    try {
      await supervisor.start()
      // First probe at the 15 s idle cadence, then confirmations every 5 s.
      await vi.advanceTimersByTimeAsync(20_500)
      expect(openDirect).toHaveBeenCalledTimes(2)
      expect(logical.getActivePath()).toBe('relay')

      await vi.advanceTimersByTimeAsync(5_500)
      expect(openDirect).toHaveBeenCalledTimes(3)
      expect(logical.getActivePath()).toBe('lan')
      expect(logical.getState()).toBe('connected')
    } finally {
      supervisor.stop()
    }
  })

  it('keeps a live Relay and backs off when direct answers but is not meaningfully faster', async () => {
    vi.useFakeTimers()
    let network = 'WIFI:192.168.5'
    const logical = new FakeLogicalClient('connected', 'relay')
    answerAfter(logical, 40)
    const openDirect = vi.fn(() => {
      const session = new FakeSession('connected')
      answerAfter(session, 35)
      return session
    })
    const supervisor = new MobileEndpointSupervisor(
      logical,
      host.id,
      relay,
      dependencies({ openDirect, readLocalNetwork: vi.fn(async () => network) })
    )
    try {
      await supervisor.start()
      await vi.advanceTimersByTimeAsync(1_000)
      // Joining a network starts the fast arrival cadence; a tie must still end it.
      network = 'WIFI:10.0.0'
      supervisor.nudge('network-change')
      await vi.advanceTimersByTimeAsync(10 * 60_000)
      expect(logical.getActivePath()).toBe('relay')
      // One dial per 60 s back-off plus the idle cadence: about 10, never one every 3 s (200).
      expect(openDirect.mock.calls.length).toBeGreaterThanOrEqual(5)
      expect(openDirect.mock.calls.length).toBeLessThanOrEqual(12)
    } finally {
      supervisor.stop()
    }
  })

  it('treats a Relay that does not answer the sample as slower', async () => {
    vi.useFakeTimers()
    const { logical, supervisor } = startOnLiveRelay(80, 5)
    logical.sendRequest.mockRejectedValue(new Error('relay request timed out'))
    try {
      await supervisor.start()
      await vi.advanceTimersByTimeAsync(26_000)
      expect(logical.getActivePath()).toBe('lan')
    } finally {
      supervisor.stop()
    }
  })

  it('does not switch on a sample that was in flight when the app went to the background', async () => {
    vi.useFakeTimers()
    const { logical, supervisor, openDirect } = startOnLiveRelay(1_000, 5)
    try {
      await supervisor.start()
      // Two faster samples, then the third is mid-flight when the app leaves the foreground.
      await vi.advanceTimersByTimeAsync(27_500)
      expect(openDirect).toHaveBeenCalledTimes(3)
      supervisor.setForeground(false)
      await vi.advanceTimersByTimeAsync(5_000)
      expect(logical.getActivePath()).toBe('relay')
      expect(openDirect).toHaveBeenCalledTimes(3)
    } finally {
      supervisor.stop()
    }
  })

  it('switches to a slow-to-authenticate direct path whose round trips are clearly faster', async () => {
    vi.useFakeTimers()
    const logical = new FakeLogicalClient('connected', 'relay')
    answerAfter(logical, 120)
    const openDirect = vi.fn(() => {
      const session = new FakeSession('connecting')
      answerAfter(session, 20)
      // ast-grep-ignore: test-no-real-time-wait -- models a 5.2 s handshake; the suite runs under fake timers
      setTimeout(() => session.publishState('connected'), 5_200)
      return session
    })
    const supervisor = new MobileEndpointSupervisor(
      logical,
      host.id,
      relay,
      dependencies({ openDirect, directPath: 'tailscale', directProbeTimeoutMs: 12_000 })
    )
    try {
      await supervisor.start()
      await vi.advanceTimersByTimeAsync(60_000)
      expect(logical.getActivePath()).toBe('tailscale')
      expect(openDirect).toHaveBeenCalledTimes(3)
    } finally {
      supervisor.stop()
    }
  })

  it('waits out the dwell before returning to a LAN that just dropped to Relay', async () => {
    vi.useFakeTimers()
    const logical = new FakeLogicalClient('connected', 'lan')
    logical.getLastConnectedAt = () => Date.now()
    answerAfter(logical, 80)
    const openDirect = vi.fn(() => {
      const session = new FakeSession('connected')
      answerAfter(session, 5)
      return session
    })
    const supervisor = new MobileEndpointSupervisor(
      logical,
      host.id,
      relay,
      dependencies({ openDirect })
    )
    try {
      await supervisor.start()
      await vi.advanceTimersByTimeAsync(0)
      logical.publishState('reconnecting')
      await vi.advanceTimersByTimeAsync(3_000)
      expect(logical.getActivePath()).toBe('relay')

      await vi.advanceTimersByTimeAsync(50_000)
      expect(openDirect).toHaveBeenCalled()
      expect(logical.getActivePath()).toBe('relay')

      await vi.advanceTimersByTimeAsync(30_000)
      expect(logical.getActivePath()).toBe('lan')
    } finally {
      supervisor.stop()
    }
  })
})
