const FORGET_AFTER_MISSED_TICKS = 30

/** A pane missing for a while was closed; a short gap is a terminal still reattaching after a restart. */
export class ClosedChatPaneSweep {
  private readonly missedTicks = new Map<string, number>()

  /** The panes to forget now: missing from this many heartbeats in a row. */
  sweep(paneKeys: Iterable<string>, present: (paneKey: string) => boolean): string[] {
    const closed: string[] = []
    for (const paneKey of paneKeys) {
      if (present(paneKey)) {
        this.missedTicks.delete(paneKey)
        continue
      }
      const missed = (this.missedTicks.get(paneKey) ?? 0) + 1
      this.missedTicks.set(paneKey, missed)
      if (missed >= FORGET_AFTER_MISSED_TICKS) {
        this.missedTicks.delete(paneKey)
        closed.push(paneKey)
      }
    }
    return closed
  }
}
