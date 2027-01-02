import { afterEach, describe, expect, it, vi } from 'vitest'
import { RelayOuterError } from '#shared/remote-runtime/relay/client/relay-e2ee-link'
import { MOBILE_RELAY_CLOSE_CODE } from '#shared/remote-runtime/relay/mobile-relay-close-codes'
import { MobileEndpointSupervisor } from './mobile-endpoint-supervisor'
import { RELAY_FOREGROUND_HEDGE_MS } from '../relay/mobile-relay-background-grace'
import { RELAY_OPENING_HEDGE_MS } from '../relay/relay-opening-hedge'
import type { MobileRelayCredentialBundle } from '../../host-credentials/mobile-relay-credential-bundle'
import type { MobileEndpointSupervisorDependencies } from './mobile-endpoint-supervisor-contract'
import type { MobileRelayRpcSession } from '../relay/mobile-relay-rpc-session-contract'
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

  it('does not let a backgrounded direct probe block a fresh LAN upgrade on resume', async () => {
    vi.useFakeTimers()
    const logical = new TrackedInboundLogicalClient('connected', 'relay')
    logical.sendRequest.mockImplementation(async () => {
      // ast-grep-ignore: test-no-real-time-wait -- fake timers drive this 100 ms Relay round trip.
      await new Promise((resolve) => setTimeout(resolve, 100))
      return { id: 'rpc-1', ok: true, result: {}, _meta: { runtimeId: 'runtime-1' } }
    })
    let directDials = 0
    const supervisor = new MobileEndpointSupervisor(
      logical,
      host.id,
      relay,
      dependencies({
        openDirect: () => new FakeSession(directDials++ === 0 ? 'connecting' : 'connected')
      })
    )
    await supervisor.start()
    try {
      await vi.advanceTimersByTimeAsync(15_000)
      supervisor.setForeground(false)
      // Past the 4 s LAN handshake bound while backgrounded.
      await vi.advanceTimersByTimeAsync(5_000)
      supervisor.setForeground(true)
      logical.emitInbound(Date.now())
      await vi.advanceTimersByTimeAsync(15_000)

      expect(logical.getActivePath()).toBe('lan')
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

  it('hedges a stalled opening relay socket after RELAY_OPENING_HEDGE_MS and closes the loser', async () => {
    vi.useFakeTimers()
    const logical = new FakeLogicalClient('reconnecting', 'lan')
    const stalledPrimary = new FakeRelaySession('connecting')
    const fastBackup = new FakeRelaySession('connecting')
    const openRelay = vi
      .fn<MobileEndpointSupervisorDependencies['openRelay']>()
      .mockReturnValueOnce(stalledPrimary)
      .mockReturnValueOnce(fastBackup)
    const supervisor = new MobileEndpointSupervisor(
      logical,
      host.id,
      relay,
      dependencies({ openRelay, directUnavailable: true })
    )
    const started = supervisor.start()
    try {
      await vi.advanceTimersByTimeAsync(0)
      expect(openRelay).toHaveBeenCalledTimes(1)

      // Primary remains stuck in opening past RELAY_OPENING_HEDGE_MS -> backup socket opens in parallel.
      await vi.advanceTimersByTimeAsync(RELAY_OPENING_HEDGE_MS)
      expect(openRelay).toHaveBeenCalledTimes(2)

      fastBackup.publishState('connected')
      await vi.advanceTimersByTimeAsync(0)
      await started

      expect(stalledPrimary.close).toHaveBeenCalled()
      expect(logical.getActivePath()).toBe('relay')
      expect(logical.getState()).toBe('connected')
    } finally {
      supervisor.stop()
    }
  })

  async function expectStaleRelayDialReplaced(
    resume: (supervisor: MobileEndpointSupervisor) => void
  ): Promise<void> {
    vi.useFakeTimers()
    const logical = new FakeLogicalClient('reconnecting', 'lan')
    const stalled = new FakeRelaySession('connecting')
    const failed = new FakeRelaySession(
      'disconnected',
      new RelayOuterError(MOBILE_RELAY_CLOSE_CODE.PEER_DROPPED)
    )
    const recovered = new FakeRelaySession('connected')
    const openRelay = vi
      .fn<MobileEndpointSupervisorDependencies['openRelay']>()
      .mockReturnValueOnce(stalled)
      .mockReturnValueOnce(failed)
      .mockReturnValueOnce(recovered)
    const supervisor = new MobileEndpointSupervisor(
      logical,
      host.id,
      relay,
      dependencies({ openRelay, directUnavailable: true })
    )
    const started = supervisor.start()
    try {
      await vi.advanceTimersByTimeAsync(0)
      expect(openRelay).toHaveBeenCalledTimes(1)

      await vi.advanceTimersByTimeAsync(2_100)
      resume(supervisor)
      await vi.advanceTimersByTimeAsync(0)
      await started
      await vi.advanceTimersByTimeAsync(0)

      expect(stalled.close).toHaveBeenCalled()
      expect(openRelay).toHaveBeenCalledTimes(2)
      expect(failed.close).toHaveBeenCalled()

      // The replacement failed; recovery must still schedule a retry.
      await vi.advanceTimersByTimeAsync(1_000)
      expect(openRelay).toHaveBeenCalledTimes(3)
      expect(logical.getState()).toBe('connected')
    } finally {
      supervisor.stop()
    }
  }

  it('replaces a stale relay dial on an app-resume nudge and retries a failed replacement', async () => {
    await expectStaleRelayDialReplaced((supervisor) => supervisor.nudge('app-resume'))
  })

  it('replaces a stale relay dial on a foreground transition and retries a failed replacement', async () => {
    await expectStaleRelayDialReplaced((supervisor) => supervisor.setForeground(true))
  })
})
