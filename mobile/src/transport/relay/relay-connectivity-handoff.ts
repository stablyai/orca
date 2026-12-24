import { connectivityHandoffs } from '../connection/connectivity-handoff'
import type { ForegroundNudgeReason } from '../connection/connection-state'
import {
  defaultCancelTimer,
  defaultScheduleTimer,
  type ScheduleTimer
} from '../../platform/timer-scheduler'

/** A host redials for at most one connectivity handoff per window; later ones wait for its end. */
export const RELAY_HANDOFF_REDIAL_WINDOW_MS = 10_000

/** The controller's clock and timers. */
export type RelayHandoffClock = {
  now: () => number
  setTimer: ScheduleTimer
  clearTimer: typeof clearTimeout
}

/**
 * One host's view of the app's connectivity handoffs (STA-20052). A new handoff gets the host one
 * dial ahead of its backoff (its streak kept), at most one per 10 s window: handoffs inside a window
 * collapse into one trailing dial at its end, so a flapping network can't make a host dial in a
 * loop. A host whose last failure was HOST_OFFLINE gets none: the relay answered authoritatively
 * that its desktop is away, so the ordinary backoff stands. A dial that began before a handoff and
 * failed on the old network books no backoff, but only as the window's one redial.
 */
export class RelayConnectivityHandoff {
  private seen: number
  private dialed: number
  private redialedAt = Number.NEGATIVE_INFINITY
  private trailing: ReturnType<typeof setTimeout> | null = null
  private lastFailureHostOffline = false
  // Infinite until a dial goes out, so a failure with no dial behind it never reads as swallowed.
  private dialStartedAt = Number.POSITIVE_INFINITY
  private clock: RelayHandoffClock = {
    now: Date.now,
    setTimer: defaultScheduleTimer,
    clearTimer: defaultCancelTimer
  }

  constructor(private readonly current: () => number = connectivityHandoffs.current) {
    this.seen = this.dialed = current()
  }

  /** A trailing dial waits for the window's end (diagnostics and tests). */
  get trailingPending(): boolean {
    return this.trailing !== null
  }

  useClock(clock: RelayHandoffClock): void {
    this.clock = clock
  }

  /** On a network change: `redial` runs now, at the window's end, or not at all (see above). */
  onNudge(reason: ForegroundNudgeReason, redial: () => void): void {
    const handoff = this.current()
    if (reason !== 'network-change' || handoff <= this.seen) {
      return
    }
    this.seen = handoff
    if (this.lastFailureHostOffline || this.trailing) {
      return
    }
    if (this.openWindow()) {
      redial()
      return
    }
    this.trailing = this.clock.setTimer(
      () => {
        this.trailing = null
        if (!this.lastFailureHostOffline) {
          this.redialedAt = this.clock.now()
          redial()
        }
      },
      this.redialedAt + RELAY_HANDOFF_REDIAL_WINDOW_MS - this.clock.now()
    )
  }

  /**
   * A restarted backoff (resume, screen open, refresh) redials now: it covers earlier handoffs,
   * opens a window, replaces any pending trailing dial, and says nothing about the desktop yet.
   */
  cover(): void {
    this.seen = Math.max(this.seen, this.current())
    this.redialedAt = this.clock.now()
    this.lastFailureHostOffline = false
    this.dispose()
  }

  /** A session came up: the desktop is reachable again. */
  noteConnected(): void {
    this.lastFailureHostOffline = false
  }

  /** A dial is going out: whatever it ends in describes the network current now. */
  beginDial(): void {
    this.dialed = this.seen
    this.dialStartedAt = this.clock.now()
  }

  /**
   * Books a failure: true when it is of a dial from before the newest handoff and it may redial now.
   * That is the window's one redial: either the handoff's own redial, swallowed while this dial was
   * in flight, or a newly opened window. Otherwise the failure books its ordinary backoff and any
   * pending trailing dial runs at the window's end.
   */
  takeStaleDial(): boolean {
    const stale = this.dialed < this.seen
    this.dialed = this.seen
    if (!stale || this.trailing) {
      return false
    }
    return this.redialedAt >= this.dialStartedAt || this.openWindow()
  }

  noteFailure(hostOffline: boolean): void {
    this.lastFailureHostOffline = hostOffline
  }

  /** Teardown (stop, unpair, background): a pending trailing dial never fires. */
  dispose(): void {
    if (this.trailing) {
      this.clock.clearTimer(this.trailing)
      this.trailing = null
    }
  }

  private openWindow(): boolean {
    const now = this.clock.now()
    if (now - this.redialedAt < RELAY_HANDOFF_REDIAL_WINDOW_MS) {
      return false
    }
    this.redialedAt = now
    return true
  }
}
