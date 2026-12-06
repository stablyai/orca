import { connectivityHandoffs } from '../connection/connectivity-handoff'
import type { ForegroundNudgeReason } from '../connection/connection-state'

/**
 * One host's view of the app's connectivity handoffs (STA-20052): the newest handoff its Relay
 * recovery restarted for, and the one current when its last dial began. A handoff restarts the
 * backoff once, however often the OS repeats the report, and a dial that began before a handoff
 * failed on the old network, so it books no backoff for the new one.
 */
export class RelayConnectivityHandoff {
  private seen: number
  private dialed: number

  constructor(private readonly current: () => number = connectivityHandoffs.current) {
    this.seen = this.dialed = current()
  }

  /** A resume always restarts the backoff; a network change only for a handoff not yet seen. */
  restarts(reason: ForegroundNudgeReason): boolean {
    if (reason === 'app-resume') {
      return true
    }
    const handoff = this.current()
    if (reason !== 'network-change' || handoff <= this.seen) {
      return false
    }
    this.seen = handoff
    return true
  }

  /** A restarted backoff redials now, which covers every handoff reported before it. */
  cover(): void {
    this.seen = Math.max(this.seen, this.current())
  }

  /** A dial is going out: whatever it ends in describes the network current now. */
  beginDial(): void {
    this.dialed = this.seen
  }

  /** True when the failure being booked is of a dial from before the newest handoff (once). */
  takeStaleDial(): boolean {
    const stale = this.dialed < this.seen
    this.dialed = this.seen
    return stale
  }
}
