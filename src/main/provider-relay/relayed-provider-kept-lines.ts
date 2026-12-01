/** Lines the daemon kept for an attach (session state long since acked), by the seq they were
 *  spooled at. Only an attach whose output is held for its consumer reads them; once read, a later
 *  attach's (after a dropped stream) are not held again. */
export class RelayedProviderKeptLines {
  readonly lines = new Map<number, string>()
  private readonly bySeq = new Map<number, string[]>()
  private read = false

  /** Whether an attach should take them: not yet read, and its output is held. */
  wanted(holding: boolean): boolean {
    return !this.read && holding
  }

  /** Keeps `line` if wanted; true when kept. A request and its answer may share one seq. */
  take(holding: boolean, seq: number, line: string): boolean {
    if (this.wanted(holding)) {
      this.lines.set(seq, line)
      const list = this.bySeq.get(seq)
      if (list) {
        list.push(line)
      } else {
        this.bySeq.set(seq, [line])
      }
      return true
    }
    return false
  }

  /** All kept lines sent at `seq`, in arrival order. */
  at(seq: number): readonly string[] {
    return this.bySeq.get(seq) ?? []
  }

  /** True once every seq in `seqs` (counting duplicates) has arrived. */
  hasAll(seqs: readonly number[]): boolean {
    if (seqs.length === 0) {
      return true
    }
    const needed = new Map<number, number>()
    for (const seq of seqs) {
      needed.set(seq, (needed.get(seq) ?? 0) + 1)
    }
    for (const [seq, count] of needed) {
      if ((this.bySeq.get(seq)?.length ?? 0) < count) {
        return false
      }
    }
    return true
  }

  clear(): void {
    this.lines.clear()
    this.bySeq.clear()
  }

  drop(): void {
    this.read = true
    this.clear()
  }
}

/** The longest the app's hand-offs (a quit's, all chats at once) wait in all for paused readers;
 *  lines one hasn't taken by then stay unacked and replay at the next launch. */
const HAND_OFF_READER_WAIT_MS = 2_000
let handOffDeadline: number | null = null

export const relayHandOffWaitMs = (): number =>
  Math.max(0, (handOffDeadline ??= Date.now() + HAND_OFF_READER_WAIT_MS) - Date.now())
