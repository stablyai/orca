import { connectivityHandoffs } from '../connection/connectivity-handoff'
import type { ForegroundNudgeReason } from '../connection/connection-state'

/** A host redials for at most one connectivity handoff per window; later ones wait for its end. */
export const RELAY_HANDOFF_REDIAL_WINDOW_MS = 10_000

/**
 * One host's view of the app's connectivity handoffs (STA-20052). A new handoff gets the host one
 * immediate dial (its backoff streak kept), at most one per 10 s window: handoffs inside a window
 * collapse into one trailing dial at its end, so a flapping network can't make a host dial in a
 * loop. A host whose last failure was HOST_OFFLINE gets none: the relay answered authoritatively
 * that its desktop is away, so the ordinary backoff stands. A dial that began before a handoff
 * failed on the old network, so it books no backoff for the new one.
 */
export class RelayConnectivityHandoff {
  private seen: number
  private dialed: number
  private redialedAt = Number.NEGATIVE_INFINITY
  private trailing: ReturnType<typeof setTimeout> | null = null
  private lastFailureHostOffline = false

  constructor(
    private readonly current: () => number = connectivityHandoffs.current,
    private readonly now: () => number = Date.now
  ) {
    this.seen = this.dialed = current()
  }

  /** On a network change: `redial` runs now, at the window's end, or not at all (see above). */
  onNudge(reason: ForegroundNudgeReason, redial: () => void): void {
    const handoff = this.current()
    if (reason !== 'network-change' || handoff <= this.seen) {
      return
    }
    this.seen = handoff
    const wait = this.redialedAt + RELAY_HANDOFF_REDIAL_WINDOW_MS - this.now()
    if (this.lastFailureHostOffline || this.trailing) {
      return
    }
    if (wait <= 0) {
      this.redialedAt = this.now()
      redial()
      return
    }
    this.trailing = setTimeout(() => {
      this.trailing = null
      if (!this.lastFailureHostOffline) {
        this.redialedAt = this.now()
        redial()
      }
    }, wait)
  }

  /** A restarted backoff (resume, screen, refresh) redials now: it covers earlier handoffs and opens a window. */
  cover(): void {
    this.seen = Math.max(this.seen, this.current())
    this.redialedAt = this.now()
  }

  /** A dial is going out: whatever it ends in describes the network current now. */
  beginDial(): void {
    this.dialed = this.seen
  }

  /** Books a failure: true when it is of a dial from before the newest handoff (once). */
  takeStaleDial(): boolean {
    const stale = this.dialed < this.seen
    this.dialed = this.seen
    return stale
  }

  noteFailure(hostOffline: boolean): void {
    this.lastFailureHostOffline = hostOffline
  }
}
