const FORGET_AFTER_MISSED_TICKS = 30

/** A pane missing for a while was closed; a short gap is a terminal still reattaching after a restart. */
export class ClosedChatPaneSweep {
  private readonly missedTicks = new Map<string, number>()
  /** The last run's panes not present since: only a complete census can tell they closed. */
  private readonly unseenRestored = new Set<string>()

  noteRestored(paneKey: string): void {
    this.unseenRestored.add(paneKey)
  }

  /** The panes to forget now: missing from this many heartbeats in a row. A partial census never
   *  counts a restored pane it has not listed, whatever started the heartbeat. */
  sweep(
    paneKeys: Iterable<string>,
    present: (paneKey: string) => boolean,
    censusComplete: boolean
  ): string[] {
    const closed: string[] = []
    for (const paneKey of paneKeys) {
      if (present(paneKey)) {
        this.unseenRestored.delete(paneKey)
        this.missedTicks.delete(paneKey)
        continue
      }
      if (!censusComplete && this.unseenRestored.has(paneKey)) {
        continue
      }
      const missed = (this.missedTicks.get(paneKey) ?? 0) + 1
      this.missedTicks.set(paneKey, missed)
      if (missed >= FORGET_AFTER_MISSED_TICKS) {
        this.missedTicks.delete(paneKey)
        this.unseenRestored.delete(paneKey)
        closed.push(paneKey)
      }
    }
    return closed
  }
}
