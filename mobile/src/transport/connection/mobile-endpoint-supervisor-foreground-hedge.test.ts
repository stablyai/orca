import { afterEach, describe, expect, it, vi } from 'vitest'
import { MobileEndpointSupervisor } from './mobile-endpoint-supervisor'
import { RELAY_FOREGROUND_HEDGE_MS } from '../relay/mobile-relay-background-grace'
import {
  FakeLogicalClient,
  FakeRelaySession,
  FakeSession,
  bundle,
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

class TrackedInboundLogicalClient extends FakeLogicalClient {
  lastInboundAt: number | null = 1_000
  getLastInboundAt = () => this.lastInboundAt
}

describe('foreground relay hedge and direct probe preemption', () => {
  afterEach(() => vi.useRealTimers())

  it('does not dial a replacement relay when the retained socket answers before the hedge window', async () => {
    vi.useFakeTimers()
    const logical = new TrackedInboundLogicalClient('connected', 'relay')
    const openRelay = vi.fn(() => new FakeRelaySession('connected'))
    const supervisor = new MobileEndpointSupervisor(
      logical,
      host.id,
      relay,
      dependencies({ openRelay, openDirect: () => new FakeSession('connecting') })
    )
    await supervisor.start()
    try {
      supervisor.setForeground(false)
      await vi.advanceTimersByTimeAsync(5_000)
      supervisor.setForeground(true)
      // Simulate authenticated probe reply arriving at 400ms (inside the 750ms hedge window).
      await vi.advanceTimersByTimeAsync(400)
      logical.lastInboundAt = 2_000
      await vi.advanceTimersByTimeAsync(RELAY_FOREGROUND_HEDGE_MS + 100)

      expect(openRelay).not.toHaveBeenCalled()
      expect(logical.getGeneration()).toBe(1)
    } finally {
      supervisor.stop()
    }
  })

  it('still allows direct return probes to recover LAN while relay is disconnected', async () => {
    vi.useFakeTimers()
    const logical = new FakeLogicalClient('connected', 'relay')
    const openRelay = vi.fn(() => new FakeRelaySession('disconnected', new Error('relay down')))
    const openDirect = vi.fn(() => new FakeSession('connected'))
    const supervisor = new MobileEndpointSupervisor(
      logical,
      host.id,
      relay,
      dependencies({ openRelay, openDirect })
    )
    await supervisor.start()
    try {
      // Relay drops and stays unreachable; direct return probe must still run across dwell and recover LAN.
      logical.publishState('disconnected')
      await vi.advanceTimersByTimeAsync(70_000)
      expect(openDirect).toHaveBeenCalled()
      expect(logical.getActivePath()).toBe('lan')
      expect(logical.getState()).toBe('connected')
    } finally {
      supervisor.stop()
    }
  })

  it('dials relay on keychain-late start when initial readBundle returns null and recovery read succeeds', async () => {
    vi.useFakeTimers()
    const logical = new FakeLogicalClient('reconnecting', 'lan')
    const readBundle = vi.fn().mockResolvedValueOnce(null).mockResolvedValue(bundle)
    const openRelay = vi.fn(() => new FakeRelaySession('connected'))
    const supervisor = new MobileEndpointSupervisor(
      logical,
      host.id,
      relay,
      dependencies({ readBundle, openRelay, directUnavailable: true })
    )
    await supervisor.start()
    try {
      await vi.advanceTimersByTimeAsync(0)
      expect(readBundle).toHaveBeenCalledTimes(2)
      expect(openRelay).toHaveBeenCalledTimes(1)
      expect(logical.getActivePath()).toBe('relay')
      expect(logical.getState()).toBe('connected')
    } finally {
      supervisor.stop()
    }
  })

  it('does not abort an active direct probe on a no-op nudge while relay is connected', async () => {
    vi.useFakeTimers()
    const logical = new FakeLogicalClient('connected', 'relay')
    const directProbeClient = new FakeSession('connecting')
    const supervisor = new MobileEndpointSupervisor(
      logical,
      host.id,
      relay,
      dependencies({ openDirect: () => directProbeClient, directProbeTimeoutMs: 4_000 })
    )
    await supervisor.start()
    try {
      supervisor.setForeground(false)
      await vi.advanceTimersByTimeAsync(1_000)
      supervisor.setForeground(true)
      await vi.advanceTimersByTimeAsync(10)
      // Foreground nudge while already connected is a no-op for relay recovery and must not kill the direct probe.
      supervisor.nudge('focus')
      await vi.advanceTimersByTimeAsync(0)
      expect(directProbeClient.close).not.toHaveBeenCalled()
    } finally {
      supervisor.stop()
    }
  })

  it('preempts an in-flight direct probe and seamlessly replaces a silent retained relay at the hedge deadline', async () => {
    vi.useFakeTimers()
    const logical = new TrackedInboundLogicalClient('connected', 'relay')
    const stateHistory: string[] = []
    logical.onStateChange((state) => stateHistory.push(state))
    const directProbeClient = new FakeSession('connecting')
    const openRelay = vi.fn(() => new FakeRelaySession('connected'))
    const supervisor = new MobileEndpointSupervisor(
      logical,
      host.id,
      relay,
      dependencies({
        openRelay,
        openDirect: () => directProbeClient,
        directProbeTimeoutMs: 12_000
      })
    )
    await supervisor.start()
    try {
      supervisor.setForeground(false)
      await vi.advanceTimersByTimeAsync(5_000)
      supervisor.setForeground(true)
      // Direct probe started at 0ms on foreground return and would hold the mutex for 12s.
      await vi.advanceTimersByTimeAsync(RELAY_FOREGROUND_HEDGE_MS)

      expect(directProbeClient.close).toHaveBeenCalled()
      expect(openRelay).toHaveBeenCalledTimes(1)
      expect(logical.getGeneration()).toBe(2)
      expect(logical.getState()).toBe('connected')
      expect(stateHistory.every((s) => s === 'connected')).toBe(true)
    } finally {
      supervisor.stop()
    }
  })

  it('aborts an in-flight hedge without cutting over if the retained socket answers mid-dial', async () => {
    vi.useFakeTimers()
    const logical = new TrackedInboundLogicalClient('connected', 'relay')
    let resolveDial!: () => void
    const replacement = new FakeRelaySession('connecting')
    logical.migrateTo.mockImplementationOnce(async (session, path, _timeout, shouldAbort) => {
      await new Promise<void>((resolve) => {
        resolveDial = resolve
      })
      if (shouldAbort?.()) {
        session.close()
        throw new Error('migration superseded')
      }
      void path
    })
    const openRelay = vi.fn(() => replacement)
    const supervisor = new MobileEndpointSupervisor(
      logical,
      host.id,
      relay,
      dependencies({ openRelay, directUnavailable: true })
    )
    await supervisor.start()
    try {
      supervisor.setForeground(false)
      await vi.advanceTimersByTimeAsync(5_000)
      supervisor.setForeground(true)
      await vi.advanceTimersByTimeAsync(RELAY_FOREGROUND_HEDGE_MS)
      expect(openRelay).toHaveBeenCalledTimes(1)

      // Retained socket answers while the hedge dial is still finishing.
      logical.lastInboundAt = 9_999
      replacement.publishState('connected')
      resolveDial()
      await vi.advanceTimersByTimeAsync(0)

      expect(replacement.close).toHaveBeenCalled()
      expect(logical.getGeneration()).toBe(1)
    } finally {
      supervisor.stop()
    }
  })

  it('preempts an in-flight direct probe immediately when the active relay drops', async () => {
    vi.useFakeTimers()
    const logical = new FakeLogicalClient('connected', 'relay')
    const directProbeClient = new FakeSession('connecting')
    const openRelay = vi.fn(() => new FakeRelaySession('connected'))
    const supervisor = new MobileEndpointSupervisor(
      logical,
      host.id,
      relay,
      dependencies({
        openRelay,
        openDirect: () => directProbeClient,
        directProbeTimeoutMs: 12_000
      })
    )
    await supervisor.start()
    try {
      supervisor.setForeground(false)
      await vi.advanceTimersByTimeAsync(1_000)
      supervisor.setForeground(true)
      await vi.advanceTimersByTimeAsync(10)

      // Active relay drops while the 12s direct probe holds the mutex.
      logical.publishState('disconnected')
      await vi.advanceTimersByTimeAsync(0)

      expect(directProbeClient.close).toHaveBeenCalled()
      expect(openRelay).toHaveBeenCalledTimes(1)
      expect(logical.getState()).toBe('connected')
    } finally {
      supervisor.stop()
    }
  })

  it('replays a relay drop that happened during a failed foreground hedge after cooldown', async () => {
    vi.useFakeTimers()
    const logical = new TrackedInboundLogicalClient('connected', 'relay')
    let rejectHedge!: (error: Error) => void
    logical.migrateTo.mockImplementationOnce(async () => {
      await new Promise<void>((_, reject) => {
        rejectHedge = reject
      })
    })
    const openRelay = vi.fn(() => new FakeRelaySession('connected'))
    const supervisor = new MobileEndpointSupervisor(
      logical,
      host.id,
      relay,
      dependencies({
        openRelay,
        resolveRelay: vi.fn().mockRejectedValueOnce(new Error('director unavailable')),
        directUnavailable: true
      })
    )
    await supervisor.start()
    try {
      supervisor.setForeground(false)
      await vi.advanceTimersByTimeAsync(5_000)
      supervisor.setForeground(true)
      await vi.advanceTimersByTimeAsync(RELAY_FOREGROUND_HEDGE_MS)
      expect(openRelay).toHaveBeenCalledTimes(1)

      // Retained relay disconnects while the foreground hedge owns the operation.
      logical.publishState('disconnected')
      // The speculative hedge then fails without scheduling its own retry.
      rejectHedge(new Error('transient hedge dial failure'))
      await vi.advanceTimersByTimeAsync(0)
      // Cooldown must defer the replay rather than redialing immediately.
      expect(openRelay).toHaveBeenCalledTimes(1)

      // Once cooldown elapses, the queued ordinary recovery reconnects.
      await vi.advanceTimersByTimeAsync(5_000)
      expect(openRelay).toHaveBeenCalledTimes(2)
      expect(logical.getState()).toBe('connected')
    } finally {
      supervisor.stop()
    }
  })
})
