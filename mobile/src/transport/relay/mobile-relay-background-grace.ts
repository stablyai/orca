import type { RelayReconnectController } from './mobile-relay-reconnect-controller'
import type { StableLogicalRpcClient } from '../connection/stable-logical-rpc-client'
import type { ScheduleTimer } from '../../platform/timer-scheduler'

// Retain a healthy Relay briefly across routine app switches without waking the app.
export const RELAY_BACKGROUND_GRACE_MS = 30_000
const MAX_RELAY_BACKGROUND_GRACE_MS = 5 * 60_000
// A retained Relay silent this long after the foreground probe gets a parallel replacement dial instead
// of waiting out the 4s liveness timeout; a live splice answers within one round trip.
export const RELAY_FOREGROUND_HEDGE_MS = 200
// The watchdog defers a probe that follows another within 4 s, and silence without a probe proves nothing: only
// a network change after this much quiet hedges. It also keeps a flapping network from piling up dead splices.
export const RELAY_NETWORK_HEDGE_QUIET_MS = 10_000

export type RelayHedge = {
  cancelIfAnswered: () => boolean
  resumeGeneration: number
  // A dial begun as the network moved may never open, so it ends with the old session and recovery dials anew.
  endsWithSession: boolean
}

type RelayBackgroundGraceDependencies = {
  now: () => number
  setTimer: ScheduleTimer
  clearTimer: typeof clearTimeout
  getGraceMs?: () => number
}

function clampRelayBackgroundGraceMs(ms: number | undefined): number {
  if (ms === undefined || !Number.isFinite(ms)) {
    return RELAY_BACKGROUND_GRACE_MS
  }
  return Math.min(
    MAX_RELAY_BACKGROUND_GRACE_MS,
    Math.max(RELAY_BACKGROUND_GRACE_MS, Math.round(ms))
  )
}

export class MobileRelayBackgroundGraceTimer {
  private deadlineAt: number | null = null
  private generation = 0
  private timer: ReturnType<typeof setTimeout> | null = null

  constructor(
    private readonly dependencies: RelayBackgroundGraceDependencies,
    private readonly onExpired: () => void
  ) {}

  arm(): void {
    this.clear()
    const graceMs = clampRelayBackgroundGraceMs(this.dependencies.getGraceMs?.())
    this.deadlineAt = this.dependencies.now() + graceMs
    const generation = this.generation
    this.timer = this.dependencies.setTimer(() => {
      if (generation !== this.generation || this.deadlineAt === null) {
        return
      }
      this.timer = null
      this.deadlineAt = null
      this.onExpired()
    }, graceMs)
  }

  consumeExpired(): boolean {
    const expired = this.deadlineAt !== null && this.dependencies.now() >= this.deadlineAt
    this.clear()
    return expired
  }

  clear(): void {
    this.generation += 1
    this.deadlineAt = null
    if (this.timer !== null) {
      this.dependencies.clearTimer(this.timer)
      this.timer = null
    }
  }
}

type Clearable = { clear(): void }
type DirectProbe = Clearable & { schedule(delayMs?: number): void; pause(): void }
type DirectGrace = Clearable & { arm(): void; stop(): void }

export class MobileRelayBackgroundGrace {
  private foregroundState = true
  private resumedFromBackground = true
  private retainedRelaySuspended = false
  private readonly timer: MobileRelayBackgroundGraceTimer
  private hedgeTimer: ReturnType<typeof setTimeout> | null = null
  private hedgeGeneration = 0
  private lastCheckAt = Number.NEGATIVE_INFINITY

  constructor(
    private readonly dependencies: RelayBackgroundGraceDependencies,
    private readonly logical: StableLogicalRpcClient,
    private readonly relayReconnect: RelayReconnectController,
    private readonly leaseRotation: Clearable,
    private readonly directProbe: DirectProbe,
    private readonly directGrace: DirectGrace,
    private readonly onForegroundReturn: () => void = () => {},
    private readonly onForegroundHedge: (hedge: RelayHedge) => void = () => {}
  ) {
    this.timer = new MobileRelayBackgroundGraceTimer(dependencies, () => this.suspendRelay())
  }

  isForeground(): boolean {
    return this.foregroundState
  }

  setForeground(foreground: boolean, fromBackground = true): void {
    const wasForeground = this.foregroundState
    this.foregroundState = foreground
    if (foreground) {
      // Do not tear down a retained Relay on return when OS suspension delayed the grace timer:
      // probe + foreground hedge verify a live socket without disconnecting or seamlessly replace a dead one.
      const graceExpired = this.timer.consumeExpired()
      // Consume a genuine background return once even if route focus already flipped foregroundState.
      const isBackgroundReturn = fromBackground && (!wasForeground || !this.resumedFromBackground)
      if (isBackgroundReturn) {
        this.resumedFromBackground = true
      }
      this.relayReconnect.handleForeground(this.logical, wasForeground, isBackgroundReturn)
      if (isBackgroundReturn || (graceExpired && !wasForeground && !fromBackground)) {
        // After an OS freeze past the background grace deadline, race the replacement dial immediately alongside the probe.
        this.armForegroundHedge(false, graceExpired ? 0 : RELAY_FOREGROUND_HEDGE_MS)
      }
      this.directProbe.schedule(0)
      this.directGrace.arm()
      if (!wasForeground || isBackgroundReturn) {
        this.onForegroundReturn()
      }
    } else {
      this.resumedFromBackground = false
      if (wasForeground) {
        this.background()
      }
    }
  }

  clearHedge(): void {
    this.hedgeGeneration += 1
    if (this.hedgeTimer !== null) {
      this.dependencies.clearTimer(this.hedgeTimer)
      this.hedgeTimer = null
    }
  }

  stop(): void {
    this.clearHedge()
    this.timer.clear()
    this.directProbe.clear()
    this.relayReconnect.clear()
    this.leaseRotation.clear()
    this.directGrace.stop()
    this.logical.setRecoveryPath(null)
  }

  handleStateFailure(): void {
    this.clearHedge()
    this.timer.clear()
    if (this.logical.getActivePath() === 'relay') {
      this.suspendRelay()
    }
  }

  /** A moved phone's old splice is usually dead: check it as on resume. While inactive it is only probed. */
  hedgeNetworkChange(): void {
    const quietMs = this.dependencies.now() - this.lastCheckAt
    this.lastCheckAt = this.dependencies.now()
    if (this.foregroundState && quietMs >= RELAY_NETWORK_HEDGE_QUIET_MS) {
      this.armForegroundHedge(true)
    }
  }

  private armForegroundHedge(endsWithSession = false, delayMs = RELAY_FOREGROUND_HEDGE_MS): void {
    this.clearHedge()
    if (this.logical.getActivePath() !== 'relay' || this.logical.getState() !== 'connected') {
      return
    }
    // Only hedge real sessions that track authenticated inbound timestamps; compare against the pre-resume
    // snapshot so clock offsets or NTP adjustments never trigger false hedges.
    const inboundBefore = this.logical.getLastInboundAt?.()
    if (inboundBefore == null) {
      return
    }
    this.lastCheckAt = this.dependencies.now()
    const resumeGeneration = this.logical.getGeneration()
    const token = this.hedgeGeneration
    this.hedgeTimer = this.dependencies.setTimer(() => {
      this.hedgeTimer = null
      if (token !== this.hedgeGeneration || !this.foregroundState) {
        return
      }
      if (
        this.logical.getGeneration() !== resumeGeneration ||
        this.logical.getActivePath() !== 'relay' ||
        this.logical.getState() !== 'connected'
      ) {
        return
      }
      const cancelIfAnswered = (): boolean => {
        const lastInboundAt = this.logical.getLastInboundAt?.()
        if (lastInboundAt == null || lastInboundAt === inboundBefore) {
          return false
        }
        this.relayReconnect.resetHedgeFailures()
        return true
      }
      if (!cancelIfAnswered()) {
        this.onForegroundHedge({ cancelIfAnswered, resumeGeneration, endsWithSession })
      }
    }, delayMs)
  }

  private background(): void {
    this.clearHedge()
    this.retainedRelaySuspended = false
    const retainsRelay =
      this.logical.getActivePath() === 'relay' && this.logical.getState() === 'connected'
    this.directProbe.pause()
    this.directGrace.clear()
    this.logical.setRecoveryPath(null)
    if (retainsRelay) {
      this.timer.arm()
      return
    }
    this.relayReconnect.clear()
    this.leaseRotation.clear()
    if (this.logical.getActivePath() === 'relay') {
      this.suspendRelay()
    }
  }

  private suspendRelay(): void {
    if (this.retainedRelaySuspended || this.logical.getActivePath() !== 'relay') {
      return
    }
    this.retainedRelaySuspended = true
    this.timer.clear()
    this.leaseRotation.clear()
    this.relayReconnect.suspendActiveRelay(this.logical)
  }
}
