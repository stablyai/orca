import type { ProviderRelayAttachResult } from '../daemon/protocol/daemon-provider-relay-protocol'

/** Lines the daemon kept for an attach (session state long since acked), by the seq they were
 *  spooled at. Only an attach whose output is held for its consumer reads them; once read, a later
 *  attach's (after a dropped stream) are not held again. */
export class RelayedProviderKeptLines {
  readonly lines = new Map<number, string>()
  private read = false
  private preamble: { arrived: () => void; finish: () => void } | null = null

  /** Whether an attach should take them: not yet read, and its output is held. */
  wanted(holding: boolean): boolean {
    return !this.read && holding
  }

  take(holding: boolean, seq: number, line: string): void {
    if (this.wanted(holding)) {
      this.lines.set(seq, line)
      this.preambleArrived()
    }
  }

  /** The attach reply and its preamble travel on separate sockets and can arrive in either order. */
  awaitPreamble(
    attach: ProviderRelayAttachResult,
    timeoutMs: number,
    kept: boolean,
    initialized: () => boolean,
    hasPending: (seq: number) => boolean
  ): Promise<void> {
    const keptSeqs = kept ? (attach.kept ?? []).map((line) => line.seq) : []
    const here = () =>
      (!attach.initializeResultSent || initialized()) &&
      attach.pending.every(hasPending) &&
      keptSeqs.every((seq) => this.lines.has(seq))
    if (here()) {
      return Promise.resolve()
    }
    return new Promise<void>((resolve) => {
      const finish = () => {
        clearTimeout(timer)
        this.preamble = null
        resolve()
      }
      const timer = setTimeout(finish, timeoutMs)
      timer.unref?.()
      this.preamble = { finish, arrived: () => void (here() && finish()) }
    })
  }

  preambleArrived(): void {
    this.preamble?.arrived()
  }

  cancelPreamble(): void {
    this.preamble?.finish()
  }

  drop(): void {
    this.read = true
    this.lines.clear()
  }
}

/** The longest the app's hand-offs (a quit's, all chats at once) wait in all for paused readers;
 *  lines one hasn't taken by then stay unacked and replay at the next launch. */
const HAND_OFF_READER_WAIT_MS = 2_000
let handOffDeadline: number | null = null

export const relayHandOffWaitMs = (): number =>
  Math.max(0, (handOffDeadline ??= Date.now() + HAND_OFF_READER_WAIT_MS) - Date.now())
