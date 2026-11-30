// 32 MiB: one checkpoint pass never copies more than this for bulk writes.
export const JOURNAL_WAL_BACKPRESSURE_FRAMES = 8_192
/** Send-critical writes pass WAL pressure up to this hard ceiling (128 MiB, unchanged), so a send never waits on bulk pacing. */
export const JOURNAL_WAL_URGENT_FRAMES = 32_768

export type JournalWalState = {
  stopped: boolean
  unknown: boolean
  log: number
}

/** Bulk writes wait on WAL pressure; urgent ones wait only for an unknown WAL or the ceiling. */
export function journalWalGated(state: JournalWalState, urgent: boolean): boolean {
  if (state.stopped) {
    return false
  }
  if (state.unknown) {
    return true
  }
  return state.log >= (urgent ? JOURNAL_WAL_URGENT_FRAMES : JOURNAL_WAL_BACKPRESSURE_FRAMES)
}

/** Writers parked on WAL admission, each resumed once its own class is admitted. */
export class JournalWalWaiters {
  private readonly parked = new Set<{ urgent: boolean; resume: () => void }>()

  get size(): number {
    return this.parked.size
  }

  park(urgent: boolean, resume: () => void): void {
    this.parked.add({ urgent, resume })
  }

  wake(gated: (urgent: boolean) => boolean): void {
    for (const waiter of this.parked) {
      if (!gated(waiter.urgent)) {
        this.parked.delete(waiter)
        waiter.resume()
      }
    }
  }
}
