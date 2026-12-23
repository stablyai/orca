import { afterEach, describe, expect, it, vi } from 'vitest'
import { MobileEndpointSupervisor } from './mobile-endpoint-supervisor'
import { RelayReconnectController } from '../relay/mobile-relay-reconnect-controller'
import { RelayOuterError } from '../../../../src/shared/remote-runtime/relay/client/relay-e2ee-link'
import {
  RELAY_BACKGROUND_GRACE_MS,
  RELAY_FOREGROUND_HEDGE_MS
} from '../relay/mobile-relay-background-grace'
import type { MobileRelayCredentialBundle } from '../../host-credentials/mobile-relay-credential-bundle'
import type { MobileEndpointSupervisorDependencies } from './mobile-endpoint-supervisor-contract'
import type { MobileRelayRpcSession } from '../relay/mobile-relay-rpc-session-contract'
import { waitForAuthenticated } from '../relay/replacement-session-authentication'
import {
  FakeLogicalClient,
  FakeRelaySession,
  FakeSession,
  bundle,
  dependencies,
  host,
  mockCredentialRotation,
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
  private readonly inboundListeners = new Set<() => void>()
  getLastInboundAt = () => this.lastInboundAt
  onInbound = (listener: () => void) => {
    this.inboundListeners.add(listener)
    return () => this.inboundListeners.delete(listener)
  }
  emitInbound(at: number): void {
    this.lastInboundAt = at
    for (const listener of this.inboundListeners) {
      listener()
    }
  }
}

function createUnconfirmedReplacement(
  failure: Error,
  whenResumeConfirmed: () => Promise<null>
): MobileRelayRpcSession {
  const base = new FakeRelaySession('connected', failure)
  return {
    sendRequest: base.sendRequest,
    subscribe: base.subscribe,
    updateTerminalSubscriptionViewport: base.updateTerminalSubscriptionViewport,
    notifyForeground: base.notifyForeground,
    close: base.close,
    getState: base.getState,
    getReconnectAttempt: base.getReconnectAttempt,
    getLastConnectedAt: base.getLastConnectedAt,
    onStateChange: base.onStateChange,
    getAttachDeadlineAt: base.getAttachDeadlineAt,
    getDialStage: base.getDialStage,
    onDialStageChange: base.onDialStageChange,
    getResumeExpiresAt: base.getResumeExpiresAt,
    getResumeConfirmation: () => null,
    whenResumeConfirmed,
    getFailure: base.getFailure
  }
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
      // The authenticated probe reply arrives inside the hedge window.
      await vi.advanceTimersByTimeAsync(RELAY_FOREGROUND_HEDGE_MS - 100)
      logical.lastInboundAt = 2_000
      await vi.advanceTimersByTimeAsync(RELAY_FOREGROUND_HEDGE_MS + 100)

      expect(openRelay).not.toHaveBeenCalled()
      expect(logical.getGeneration()).toBe(1)
    } finally {
      supervisor.stop()
    }
  })

  it('keeps a retained relay that answers 450 ms after resume and hedges one silent at 500 ms', async () => {
    vi.useFakeTimers()
    const codes: (string | undefined)[] = []
    const run = async (answerAtMs: number | null) => {
      const logical = new TrackedInboundLogicalClient('connected', 'relay')
      const openRelay = vi.fn(() => new FakeRelaySession('connected'))
      const supervisor = new MobileEndpointSupervisor(
        logical,
        host.id,
        relay,
        dependencies({
          openRelay,
          directUnavailable: true,
          onLog: (entry) => codes.push(entry.code)
        })
      )
      await supervisor.start()
      supervisor.setForeground(false)
      await vi.advanceTimersByTimeAsync(5_000)
      supervisor.setForeground(true)
      if (answerAtMs !== null) {
        await vi.advanceTimersByTimeAsync(answerAtMs)
        logical.emitInbound(5_000 + answerAtMs)
      }
      await vi.advanceTimersByTimeAsync(500 - (answerAtMs ?? 0))
      supervisor.stop()
      return openRelay.mock.calls.length
    }
    expect(await run(450)).toBe(0)
    expect(codes).not.toContain('relay-hedge-fired')
    expect(await run(null)).toBe(1)
    expect(codes).toContain('relay-hedge-fired')
    expect(codes).not.toContain('relay-hedge-aborted')
  })

  it('hedges a network change once, and not again until the network has been quiet', async () => {
    vi.useFakeTimers()
    const logical = new TrackedInboundLogicalClient('connected', 'relay')
    const openRelay = vi.fn(() => new FakeRelaySession('disconnected', new RelayOuterError(1006)))
    const supervisor = new MobileEndpointSupervisor(
      logical,
      host.id,
      relay,
      dependencies({ openRelay, directUnavailable: true })
    )
    await supervisor.start()
    try {
      supervisor.nudge('network-change')
      await vi.advanceTimersByTimeAsync(RELAY_FOREGROUND_HEDGE_MS)
      const hedged = openRelay.mock.calls.length
      expect(hedged).toBeGreaterThan(0)
      // The watchdog defers most of these probes, so the silence after them proves nothing.
      for (let i = 0; i < 20; i++) {
        supervisor.nudge('network-change')
        await vi.advanceTimersByTimeAsync(9_000)
      }
      expect(openRelay).toHaveBeenCalledTimes(hedged)
      await vi.advanceTimersByTimeAsync(1_000)
      supervisor.nudge('network-change')
      await vi.advanceTimersByTimeAsync(RELAY_FOREGROUND_HEDGE_MS)
      expect(openRelay.mock.calls.length).toBeGreaterThan(hedged)
    } finally {
      supervisor.stop()
    }
  })

  it('gives up a network-change spare that never opened once the old relay is dead', async () => {
    vi.useFakeTimers()
    const logical = new TrackedInboundLogicalClient('connected', 'relay')
    logical.migrateTo.mockImplementationOnce((session, _path, timeoutMs = 12_000, shouldAbort) =>
      waitForAuthenticated(session, timeoutMs, shouldAbort, (check) => logical.onStateChange(check))
    )
    const stuck = new FakeRelaySession('connecting')
    const openRelay = vi.fn(() => new FakeRelaySession('connected')).mockReturnValueOnce(stuck)
    const supervisor = new MobileEndpointSupervisor(
      logical,
      host.id,
      relay,
      dependencies({ openRelay, directUnavailable: true })
    )
    await supervisor.start()
    try {
      supervisor.nudge('network-change')
      await vi.advanceTimersByTimeAsync(8_000)
      expect(openRelay).toHaveBeenCalledTimes(1)
      logical.publishState('disconnected')
      await vi.advanceTimersByTimeAsync(1_000)
      expect(stuck.close).toHaveBeenCalled()
      expect(openRelay).toHaveBeenCalledTimes(2)
      expect(logical.getState()).toBe('connected')
    } finally {
      supervisor.stop()
    }
  })

  it('books a failed hedge dial as a spare beside the live relay', async () => {
    vi.useFakeTimers()
    const registerFailure = vi.spyOn(RelayReconnectController.prototype, 'registerFailure')
    const logical = new TrackedInboundLogicalClient('connected', 'relay')
    const openRelay = vi.fn(() => new FakeRelaySession('disconnected', new RelayOuterError(1006)))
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
      expect(openRelay).toHaveBeenCalled()
      expect(registerFailure).toHaveBeenCalledWith(
        expect.any(RelayOuterError),
        false,
        expect.objectContaining({ spare: true })
      )
      expect(logical.getState()).toBe('connected')
    } finally {
      supervisor.stop()
      registerFailure.mockRestore()
    }
  })

  it('re-arms a lease rotation that comes due inside a spare-dial cooldown', async () => {
    vi.useFakeTimers()
    const logical = new TrackedInboundLogicalClient('disconnected', 'relay')
    const refused = () => new FakeRelaySession('disconnected', new RelayOuterError(4503))
    const openRelay = vi
      .fn(() => new FakeRelaySession('connected'))
      // A lease expiring at 90 s brings the rotation due at 60 s.
      .mockReturnValueOnce(new FakeRelaySession('connected', null, Date.now() + 90_000))
    const supervisor = new MobileEndpointSupervisor(
      logical,
      host.id,
      relay,
      dependencies({ openRelay, directUnavailable: true })
    )
    try {
      await supervisor.start()
      await vi.advanceTimersByTimeAsync(50_000)
      supervisor.setForeground(false)
      await vi.advanceTimersByTimeAsync(5_000)
      // The foreground hedge at 55.5 s is refused, opening a ~7.5 s spare cooldown over the 60 s rotation.
      openRelay.mockImplementationOnce(refused).mockImplementationOnce(refused)
      supervisor.setForeground(true)
      await vi.advanceTimersByTimeAsync(RELAY_FOREGROUND_HEDGE_MS)
      const dialsAfterHedge = openRelay.mock.calls.length
      await vi.advanceTimersByTimeAsync(4_500)
      expect(openRelay.mock.calls.length).toBe(dialsAfterHedge)

      // The deferred rotation retries when that cooldown ends, not at the next resume.
      await vi.advanceTimersByTimeAsync(5_000)
      expect(openRelay.mock.calls.length).toBe(dialsAfterHedge + 1)
      expect(logical.getGeneration()).toBeGreaterThan(2)
    } finally {
      supervisor.stop()
    }
  })

  it('backs failed lease-rotation dials off instead of retrying every 5 s', async () => {
    vi.useFakeTimers()
    const registerFailure = vi.spyOn(RelayReconnectController.prototype, 'registerFailure')
    const logical = new FakeLogicalClient('disconnected', 'relay')
    const openRelay = vi
      .fn(() => new FakeRelaySession('disconnected', new RelayOuterError(4503)))
      // A lease expiring at 90 s brings the rotation due at 60 s.
      .mockReturnValueOnce(new FakeRelaySession('connected', null, Date.now() + 90_000))
    const supervisor = new MobileEndpointSupervisor(
      logical,
      host.id,
      relay,
      dependencies({ openRelay, directUnavailable: true })
    )
    try {
      await supervisor.start()
      expect(logical.getState()).toBe('connected')
      // The lease rotation comes due at 60 s; the cell then refuses every spare dial while the splice stays up.
      await vi.advanceTimersByTimeAsync(60_000)
      // Each attempt is a dial plus one director-resolved redial for the draining cell.
      expect(registerFailure).toHaveBeenCalledTimes(1)
      await vi.advanceTimersByTimeAsync(120_000)
      // A flat 5 s retry would make 24 more attempts; the 15 s -> 60 s spare backoff (low jitter) makes 5.
      expect(registerFailure).toHaveBeenCalledTimes(6)
      expect(registerFailure.mock.calls.every(([, , dial]) => dial?.spare === true)).toBe(true)
      expect(logical.getState()).toBe('connected')
    } finally {
      supervisor.stop()
      registerFailure.mockRestore()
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
        directProbeTimeoutMs: 12_000,
        // Off the network where direct last worked, so Relay recovery owes direct no head start.
        lastGoodPathWasDirectHere: vi.fn(async () => false)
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

  it('does not arm a foreground hedge after a brief non-background interruption', async () => {
    vi.useFakeTimers()
    const logical = new TrackedInboundLogicalClient('connected', 'relay')
    const openRelay = vi.fn(() => new FakeRelaySession('connected'))
    const supervisor = new MobileEndpointSupervisor(
      logical,
      host.id,
      relay,
      dependencies({ openRelay, directUnavailable: true })
    )
    await supervisor.start()
    try {
      // Simulate iOS active -> inactive -> active (Control Center / Face ID) without entering background.
      supervisor.setForeground(false, false)
      await vi.advanceTimersByTimeAsync(2_000)
      supervisor.setForeground(true, false)
      await vi.advanceTimersByTimeAsync(RELAY_FOREGROUND_HEDGE_MS + 500)
      expect(openRelay).not.toHaveBeenCalled()
    } finally {
      supervisor.stop()
    }
  })

  it('preserves a working relay when a replacement fails async resume confirmation', async () => {
    vi.useFakeTimers()
    const logical = new TrackedInboundLogicalClient('connected', 'relay')
    let settleConfirm!: (value: null) => void
    const replacement = createUnconfirmedReplacement(
      new Error('relay resume confirmation missing'),
      () =>
        new Promise<null>((resolve) => {
          settleConfirm = resolve
        })
    )
    const openRelay = vi.fn<MobileEndpointSupervisorDependencies['openRelay']>(() => replacement)
    const supervisor = new MobileEndpointSupervisor(
      logical,
      host.id,
      relay,
      dependencies({
        openRelay,
        resolveRelay: vi.fn().mockRejectedValue(new Error('director unavailable')),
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

      settleConfirm(null)
      await vi.advanceTimersByTimeAsync(0)

      expect(replacement.close).toHaveBeenCalled()
      expect(logical.migrateTo).not.toHaveBeenCalled()
      expect(logical.getGeneration()).toBe(1)
      expect(logical.getState()).toBe('connected')
    } finally {
      supervisor.stop()
    }
  })

  it('does not overwrite a newly rotated credential bundle when a relay dial withdraws', async () => {
    vi.useFakeTimers()
    const logical = new FakeLogicalClient('reconnecting', 'lan')
    let resolveDial!: () => void
    logical.migrateTo.mockImplementationOnce(async () => {
      await new Promise<void>((resolve) => {
        resolveDial = resolve
      })
      throw new Error('migration superseded')
    })
    const writeBundle = vi.fn<(next: MobileRelayCredentialBundle) => Promise<void>>(async () => {})
    const openRelay = vi.fn<MobileEndpointSupervisorDependencies['openRelay']>(
      () => new FakeRelaySession('connected')
    )
    const supervisor = new MobileEndpointSupervisor(
      logical,
      host.id,
      relay,
      dependencies({
        openRelay,
        writeBundle,
        readBundle: async () => ({
          ...bundle,
          current: { ...bundle.current, version: 2, expiresAt: Date.now() + 60_000 }
        }),
        directUnavailable: true
      })
    )
    mockCredentialRotation(logical)
    const started = supervisor.start()
    try {
      await vi.advanceTimersByTimeAsync(0)
      expect(openRelay).toHaveBeenCalledTimes(1)
      // Direct connects and rotates credentials from v2 -> v3 while the relay dial is still in flight.
      logical.publishState('connected')
      await vi.advanceTimersByTimeAsync(0)
      expect(writeBundle).toHaveBeenCalled()
      const rotated = writeBundle.mock.calls.at(-1)?.[0]
      expect(rotated?.current.version).toBe(3)

      // The in-flight relay dial withdraws; subsequent relay dial must use v3, not stale v2.
      resolveDial()
      await started
      await vi.advanceTimersByTimeAsync(0)

      logical.publishState('disconnected')
      await vi.advanceTimersByTimeAsync(0)
      expect(openRelay).toHaveBeenCalledTimes(2)
      expect(openRelay.mock.calls[1]?.[1].version).toBe(3)
    } finally {
      supervisor.stop()
    }
  })

  it('aborts a silent in-flight hedge immediately when the retained socket reports inbound traffic', async () => {
    vi.useFakeTimers()
    const logical = new TrackedInboundLogicalClient('connected', 'relay')
    // Use real waitForAuthenticated behavior via replacement staying in connecting (no stage/state events).
    logical.migrateTo.mockImplementationOnce(
      async (session, _path, timeoutMs = 12_000, shouldAbort) => {
        await waitForAuthenticated(session, timeoutMs, shouldAbort, (check) =>
          logical.onInbound(check)
        )
      }
    )
    const silentReplacement = new FakeRelaySession('connecting')
    const codes: (string | undefined)[] = []
    const openRelay = vi.fn<MobileEndpointSupervisorDependencies['openRelay']>(
      () => silentReplacement
    )
    const supervisor = new MobileEndpointSupervisor(
      logical,
      host.id,
      relay,
      dependencies({
        openRelay,
        directUnavailable: true,
        onLog: (entry) => codes.push(entry.code)
      })
    )
    await supervisor.start()
    try {
      supervisor.setForeground(false)
      await vi.advanceTimersByTimeAsync(5_000)
      supervisor.setForeground(true)
      await vi.advanceTimersByTimeAsync(RELAY_FOREGROUND_HEDGE_MS)
      expect(openRelay).toHaveBeenCalledTimes(1)

      // Retained socket answers 10ms later while the hedge socket is completely silent.
      await vi.advanceTimersByTimeAsync(10)
      logical.emitInbound(99_999)
      await vi.advanceTimersByTimeAsync(0)

      expect(codes).toContain('relay-hedge-aborted')
      expect(silentReplacement.close).toHaveBeenCalled()
      expect(logical.getGeneration()).toBe(1)
    } finally {
      supervisor.stop()
    }
  })

  it('does not arm a foreground hedge when focus nudge fires during a non-background interruption', async () => {
    vi.useFakeTimers()
    const logical = new TrackedInboundLogicalClient('connected', 'relay')
    const openRelay = vi.fn(() => new FakeRelaySession('connected'))
    const supervisor = new MobileEndpointSupervisor(
      logical,
      host.id,
      relay,
      dependencies({ openRelay, directUnavailable: true })
    )
    await supervisor.start()
    try {
      supervisor.setForeground(false, false)
      supervisor.nudge('focus')
      supervisor.setForeground(true, false)
      await vi.advanceTimersByTimeAsync(RELAY_FOREGROUND_HEDGE_MS + 500)
      expect(openRelay).not.toHaveBeenCalled()
    } finally {
      supervisor.stop()
    }
  })

  it('cuts over immediately if the incumbent disconnects while an authenticated replacement awaits confirmation', async () => {
    vi.useFakeTimers()
    const logical = new TrackedInboundLogicalClient('connected', 'relay')
    const replacement = createUnconfirmedReplacement(
      new Error('unused'),
      () => new Promise<null>(() => {})
    )
    const openRelay = vi.fn<MobileEndpointSupervisorDependencies['openRelay']>(() => replacement)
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
      // Still waiting on confirmation while incumbent is connected.
      expect(logical.migrateTo).not.toHaveBeenCalled()

      // Incumbent dies mid-wait: authenticated replacement must cut over right away.
      logical.publishState('disconnected')
      await vi.advanceTimersByTimeAsync(0)

      expect(logical.migrateTo).toHaveBeenCalledTimes(1)
      expect(logical.getState()).toBe('connected')
      expect(logical.getGeneration()).toBe(2)
    } finally {
      supervisor.stop()
    }
  })

  it('still runs the foreground hedge when route focus arrives before native active after background', async () => {
    vi.useFakeTimers()
    const logical = new TrackedInboundLogicalClient('connected', 'relay')
    const openRelay = vi.fn(() => new FakeRelaySession('connected'))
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
      // Route focus fires before native AppState active (fromBackground=false), then native active arrives.
      supervisor.nudge('focus')
      supervisor.setForeground(true, true)
      await vi.advanceTimersByTimeAsync(RELAY_FOREGROUND_HEDGE_MS)
      expect(openRelay).toHaveBeenCalledTimes(1)
      expect(logical.getGeneration()).toBe(2)
    } finally {
      supervisor.stop()
    }
  })

  it('cancels a stalled replacement dial on background so a subsequent foreground return recovers immediately', async () => {
    vi.useFakeTimers()
    const logical = new TrackedInboundLogicalClient('connected', 'relay')
    logical.migrateTo.mockImplementationOnce(
      async (session, _path, timeoutMs = 12_000, shouldAbort, subscribeAbort) => {
        await waitForAuthenticated(session, timeoutMs, shouldAbort, subscribeAbort)
      }
    )
    const stalledReplacement = new FakeRelaySession('connecting')
    let dialCount = 0
    const openRelay = vi.fn(() => {
      dialCount += 1
      return dialCount === 1 ? stalledReplacement : new FakeRelaySession('connected')
    })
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

      // Backgrounding must abort the silent replacement immediately and release supervisor ownership.
      supervisor.setForeground(false)
      await vi.advanceTimersByTimeAsync(0)
      expect(stalledReplacement.close).toHaveBeenCalled()

      // A second foreground return + incumbent drop recovers immediately instead of waiting 30s.
      supervisor.setForeground(true)
      logical.publishState('disconnected')
      await vi.advanceTimersByTimeAsync(0)
      expect(openRelay).toHaveBeenCalledTimes(2)
      expect(logical.getState()).toBe('connected')
    } finally {
      supervisor.stop()
    }
  })

  it('keeps a live retained relay on foreground return after OS suspension past the background grace deadline', async () => {
    vi.useFakeTimers()
    let clock = 1_000
    const logical = new TrackedInboundLogicalClient('connected', 'relay')
    const openRelay = vi.fn(() => new FakeRelaySession('connected'))
    const supervisor = new MobileEndpointSupervisor(
      logical,
      host.id,
      relay,
      dependencies({ now: () => clock, openRelay, directUnavailable: true })
    )
    await supervisor.start()
    try {
      supervisor.setForeground(false)
      // Simulate iOS suspending JS past the 30s background grace deadline without firing the timer.
      clock += RELAY_BACKGROUND_GRACE_MS + 15_000
      supervisor.setForeground(true)

      expect(logical.suspendActiveSession).not.toHaveBeenCalled()
      expect(logical.getState()).toBe('connected')

      // Retained socket answers the foreground probe within the hedge window -> zero reconnect.
      await vi.advanceTimersByTimeAsync(RELAY_FOREGROUND_HEDGE_MS - 100)
      logical.emitInbound(clock + RELAY_FOREGROUND_HEDGE_MS - 100)
      await vi.advanceTimersByTimeAsync(RELAY_FOREGROUND_HEDGE_MS + 100)

      expect(openRelay).not.toHaveBeenCalled()
      expect(logical.getGeneration()).toBe(1)
    } finally {
      supervisor.stop()
    }
  })
})
