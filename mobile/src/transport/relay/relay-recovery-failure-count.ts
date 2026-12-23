import { isHostAttachTimeout } from '../../../../src/shared/remote-runtime/relay/client/relay-host-offline-streak'
import { RelayConnectivityHandoff } from './relay-connectivity-handoff'
import { isRelayGoingAway } from './relay-credential-eligibility'

/** The one redial a streak gets ahead of its backoff; 'host-returning' waits out the desktop's own redial. */
export type RelayRedial = 'quick' | 'host-returning'

export class RelayRecoveryFailureCount {
  private count = 0
  private hostOfflineRedialSpent = false
  private goingAwayRedialSpent = false
  // A phone whose computer was never reached earns no redial, so computers that are off cost nothing.
  private sessionSinceHostOffline = false
  private spareFailures = 0
  private reporter: ((count: number) => void) | null = null
  /** The connectivity handoffs this streak was counted across (STA-20052). */
  readonly handoffs = new RelayConnectivityHandoff()
  /** The last recorded failure was of a dial from before the newest handoff: it was not counted. */
  staleDial = false
  // When the backoff redials anyway, while a 'host-returning' try runs ahead of it.
  private ordinaryAt: number | null = null

  constructor(private readonly stableConnectionMs: number) {}

  /** The failed spare-dial streak, kept apart from the live session's; any relay connection ends it. */
  noteSpareFailure(): number {
    return ++this.spareFailures
  }

  noteSession(): void {
    this.spareFailures = 0
    this.ordinaryAt = null
    this.sessionSinceHostOffline = true
  }

  /** After a long background the computer may be long off, so its last session earns no early redial. */
  forgetSession(): void {
    this.sessionSinceHostOffline = false
  }

  current(): number {
    return this.count
  }

  reportTo(reporter: (count: number) => void): void {
    this.reporter = reporter
    reporter(this.count)
  }

  record(resetFirst: boolean): number {
    if (resetFirst) {
      this.hostOfflineRedialSpent = this.goingAwayRedialSpent = false
    }
    this.update((resetFirst ? 0 : this.count) + 1)
    return this.count
  }

  // Why: one quick redial per streak; a desktop whose data link keeps missing
  // the attach deadline falls back to the known-offline wait.
  /** Books what a failure was, and claims the streak's one redial ahead of the backoff if it earned it. */
  noteFailure(
    hostOffline: boolean,
    error: Error | null,
    retryScheduled = true
  ): RelayRedial | null {
    this.handoffs.noteFailure(hostOffline)
    // HOST_OFFLINE is the relay's authoritative answer, whichever network the dial left on.
    this.staleDial &&= !hostOffline
    if (hostOffline) {
      return this.claimHostOfflineRedial(error)
    }
    // A stale-handoff dial already redials at once, and an unscheduled failure redials nothing.
    return retryScheduled && !this.staleDial && this.claimGoingAwayRedial(error) ? 'quick' : null
  }

  // An attach timeout, or the first 4404 after a session: that computer was just there.
  private claimHostOfflineRedial(error: Error | null): RelayRedial | null {
    const attachTimeout = isHostAttachTimeout(error)
    const hostWasThere = attachTimeout || this.sessionSinceHostOffline
    this.sessionSinceHostOffline = false
    if (!hostWasThere || this.hostOfflineRedialSpent) {
      return null
    }
    this.hostOfflineRedialSpent = true
    return attachTimeout ? 'quick' : 'host-returning'
  }

  // One quick redial per streak for a 1001 close; a relay that keeps closing falls back to backoff.
  claimGoingAwayRedial(error: Error | null): boolean {
    if (!isRelayGoingAway(error) || this.goingAwayRedialSpent) {
      return false
    }
    this.goingAwayRedialSpent = true
    return true
  }

  recordAfterConnection(connectedAt: number | null, now: number): number {
    this.staleDial = this.handoffs.takeStaleDial()
    return this.staleDial || this.ordinaryAt !== null
      ? this.count
      : this.record(connectedAt != null && now - connectedAt >= this.stableConnectionMs)
  }

  // A failed 'host-returning' try costs nothing: it is not counted, and the ordinary redial keeps its time.
  nextDelayMs(
    now: number,
    floorMs: number,
    redial: RelayRedial | null,
    backoffMs: (redial: RelayRedial | null) => number
  ): number {
    const dueAt = this.staleDial ? now : redial ? null : this.ordinaryAt
    this.ordinaryAt = null
    if (dueAt !== null) {
      return Math.max(0, floorMs, dueAt - now)
    }
    const delay = backoffMs(redial)
    const ordinary = redial === 'host-returning' ? backoffMs(null) : delay
    if (ordinary <= delay) {
      return ordinary
    }
    this.ordinaryAt = now + ordinary
    return delay
  }

  // A restarted streak redials now, which covers every handoff reported before it.
  reset(): void {
    this.hostOfflineRedialSpent = this.goingAwayRedialSpent = false
    this.ordinaryAt = null
    this.update(0)
    this.handoffs.cover()
  }

  private update(count: number): void {
    if (this.count === count) {
      return
    }
    this.count = count
    this.reporter?.(count)
  }
}
