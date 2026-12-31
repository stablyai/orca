// Reference-counted holds on a question taker while a Home Chat replacement hands its Runs over.
export class QuestionTakerHolds {
  private readonly counts = new Map<string, number>()
  private readonly deferred = new Set<string>()
  private awaiting: ReadonlySet<string> | null = null
  private resume: ((taker: string) => void) | null = null

  get size(): number {
    return this.counts.size
  }

  /** Binds the active reconciler to resume when the last hold on a taker releases. */
  attach(awaiting: ReadonlySet<string>, resume: (taker: string) => void): void {
    this.awaiting = awaiting
    this.resume = resume
  }

  /** Detaches a stopped reconciler without clearing a newer one already attached. */
  detach(awaiting: ReadonlySet<string>): void {
    if (this.awaiting === awaiting) {
      this.awaiting = null
      this.resume = null
    }
  }

  /** Defers a decision for `taker` while held; returns true when callers must skip deciding now. */
  defer(taker: string): boolean {
    if (!this.counts.has(taker)) {
      return false
    }
    this.deferred.add(taker)
    return true
  }

  /** Holds `taker` until the returned idempotent release runs. */
  hold(taker: string): () => void {
    this.counts.set(taker, (this.counts.get(taker) ?? 0) + 1)
    let released = false
    return () => {
      if (released) {
        return
      }
      released = true
      const remaining = (this.counts.get(taker) ?? 1) - 1
      if (remaining > 0) {
        this.counts.set(taker, remaining)
        return
      }
      this.counts.delete(taker)
      if (this.deferred.delete(taker) || this.awaiting?.has(taker)) {
        this.resume?.(taker)
      }
    }
  }
}
