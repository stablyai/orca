import { RelayDirectorHttpError } from '../../../../src/shared/remote-runtime/relay/client/relay-director-resolve'
import { RelayOuterError } from '../../../../src/shared/remote-runtime/relay/client/relay-e2ee-link'
import { isHostAttachTimeout } from '../../../../src/shared/remote-runtime/relay/client/relay-host-offline-streak'
import { RelayConnectivityHandoff } from './relay-connectivity-handoff'
import { isRelayGoingAway } from './relay-credential-eligibility'

function isSpareRefusal(error: Error | null | undefined): boolean {
  return (
    error instanceof RelayDirectorHttpError ||
    (error instanceof RelayOuterError && error.code >= 4000)
  )
}

export class RelayRecoveryFailureCount {
  private count = 0
  private attachTimeoutRedialSpent = false
  private goingAwayRedialSpent = false
  private spareFailures = 0
  private spareRefused = false
  private reporter: ((count: number) => void) | null = null
  /** The connectivity handoffs this streak was counted across (STA-20052). */
  readonly handoffs = new RelayConnectivityHandoff()
  /** The last recorded failure was of a dial from before the newest handoff: it was not counted. */
  staleDial = false

  constructor(private readonly stableConnectionMs: number) {}

  noteSpareFailure(error: Error | null, earlier?: Error): number {
    // A live socket answering does not mean the director or cell will admit a new one.
    this.spareRefused ||= isSpareRefusal(error) || isSpareRefusal(earlier)
    return ++this.spareFailures
  }

  resetTransportFailures(): void {
    if (!this.spareRefused) {
      this.resetSpareFailures()
    }
  }

  resetSpareFailures(): void {
    this.spareRefused = false
    this.spareFailures = 0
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
      this.attachTimeoutRedialSpent = this.goingAwayRedialSpent = false
    }
    this.update((resetFirst ? 0 : this.count) + 1)
    return this.count
  }

  // Why: one quick redial per streak; a desktop whose data link keeps missing
  // the attach deadline falls back to the known-offline wait.
  /** Books what a failure was; true for the one quick redial an attach timeout or a 1001 close gets. */
  noteFailure(hostOffline: boolean, error: Error | null, retryScheduled = true): boolean {
    this.handoffs.noteFailure(hostOffline)
    // HOST_OFFLINE is the relay's authoritative answer, whichever network the dial left on.
    this.staleDial &&= !hostOffline
    if (hostOffline) {
      return this.claimAttachTimeoutRedial(error)
    }
    // A stale-handoff dial already redials at once, and an unscheduled failure redials nothing.
    return retryScheduled && !this.staleDial && this.claimGoingAwayRedial(error)
  }

  claimAttachTimeoutRedial(error: Error | null): boolean {
    if (!isHostAttachTimeout(error) || this.attachTimeoutRedialSpent) {
      return false
    }
    this.attachTimeoutRedialSpent = true
    return true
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
    const stable = connectedAt != null && now - connectedAt >= this.stableConnectionMs
    this.staleDial = this.handoffs.takeStaleDial()
    if (!this.staleDial) {
      return this.record(stable)
    }
    // A stale dial counts nothing, but a stable session it ended still outlived the old streak.
    if (stable) {
      this.attachTimeoutRedialSpent = this.goingAwayRedialSpent = false
      this.update(0)
    }
    return this.count
  }

  // A restarted streak redials now, which covers every handoff reported before it.
  reset(): void {
    this.attachTimeoutRedialSpent = this.goingAwayRedialSpent = false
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
