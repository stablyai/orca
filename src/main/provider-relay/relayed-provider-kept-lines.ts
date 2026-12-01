import type * as RelayProtocol from '../daemon/protocol/daemon-provider-relay-protocol'

/** Lines the daemon kept for an attach (session state long since acked), by the seq they were
 *  spooled at. Only an attach whose output is held for its consumer reads them; once read, a later
 *  attach's (after a dropped stream) are not held again. */
export class RelayedProviderKeptLines {
  readonly lines = new Map<number, string>()
  private read = false

  /** Whether an attach should take them: not yet read, and its output is held. */
  wanted(holding: boolean): boolean {
    return !this.read && holding
  }

  /** Keeps `line` if wanted; true when kept. */
  take(holding: boolean, seq: number, line: string): boolean {
    if (this.wanted(holding)) {
      this.lines.set(seq, line)
      return true
    }
    return false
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

export function awaitRelayPreamble(
  attach: RelayProtocol.ProviderRelayAttachResult,
  timeoutMs: number,
  kept: boolean,
  hasInitialize: () => boolean,
  hasPending: (seq: number) => boolean,
  hasKept: (seq: number) => boolean,
  onArrive: (listener: (() => void) | null) => void
): Promise<void> {
  const { initializeResultSent: initialize, pending: pendingSeqs } = attach
  const keptSeqs = kept ? (attach.kept ?? []).map((line) => line.seq) : []
  const here = (): boolean =>
    (!initialize || hasInitialize()) && pendingSeqs.every(hasPending) && keptSeqs.every(hasKept)
  if (here()) {
    return Promise.resolve()
  }
  return new Promise<void>((resolve) => {
    const done = (): void => {
      clearTimeout(timer)
      onArrive(null)
      resolve()
    }
    const timer = setTimeout(done, timeoutMs)
    timer.unref?.()
    onArrive(() => void (here() && done()))
  })
}

/**
 * Waits until a tail-overflow reattach's stream replay (or cap-induced overflow) and pending
 * preamble have arrived, or until `timeoutMs` / cancellation.
 */
export function awaitRelayCondition(
  isReady: () => boolean,
  timeoutMs: number,
  register: (onEvent: (() => void) | null, cancel: (() => void) | null) => void
): Promise<void> {
  if (isReady()) {
    return Promise.resolve()
  }
  return new Promise<void>((resolve) => {
    let settled = false
    const done = (): void => {
      if (settled) {
        return
      }
      settled = true
      clearTimeout(timer)
      register(null, null)
      resolve()
    }
    const timer = setTimeout(done, timeoutMs)
    timer.unref?.()
    register(() => void (isReady() && done()), done)
  })
}
