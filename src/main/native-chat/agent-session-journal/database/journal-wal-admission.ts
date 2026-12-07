export const JOURNAL_WAL_BACKPRESSURE_FRAMES = 32_768
/** Send-critical writes pass WAL pressure up to this hard ceiling, so their WAL growth stays bounded. */
export const JOURNAL_WAL_URGENT_FRAMES = 2 * JOURNAL_WAL_BACKPRESSURE_FRAMES

export type JournalWalState = {
  stopped: boolean
  unknown: boolean
  log: number
  extra: number
}

/** Bulk writes wait on WAL pressure; urgent ones wait only for an unknown WAL or the ceiling. */
export function journalWalGated(state: JournalWalState, urgent: boolean): boolean {
  if (state.stopped) {
    return false
  }
  if (state.unknown) {
    return true
  }
  const ceiling = urgent ? JOURNAL_WAL_URGENT_FRAMES : JOURNAL_WAL_BACKPRESSURE_FRAMES
  return state.log >= ceiling + state.extra
}

/** Writers parked on WAL admission, each resumed once its own class is admitted or released. */
export class JournalWalWaiters {
  private readonly parked = new Set<{ urgent: boolean; resume: (released?: boolean) => void }>()

  get size(): number {
    return this.parked.size
  }

  park(urgent: boolean, resume: (released?: boolean) => void): void {
    this.parked.add({ urgent, resume })
  }

  /** Ends a class's wait with no admission: its writer no longer has work in that class. */
  release(urgent: boolean): void {
    for (const waiter of this.parked) {
      if (waiter.urgent === urgent) {
        this.parked.delete(waiter)
        waiter.resume(true)
      }
    }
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
