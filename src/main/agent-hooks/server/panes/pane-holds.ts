/** Counts who holds each pane key; the key stays held until every one lets go. */
export class PaneHolds {
  private readonly counts = new Map<string, number>()

  has(paneKey: string): boolean {
    return this.counts.has(paneKey)
  }

  /** Answers its release, to be called once. */
  hold(paneKey: string): () => void {
    this.counts.set(paneKey, (this.counts.get(paneKey) ?? 0) + 1)
    return () => {
      const remaining = (this.counts.get(paneKey) ?? 1) - 1
      if (remaining > 0) {
        this.counts.set(paneKey, remaining)
      } else {
        this.counts.delete(paneKey)
      }
    }
  }
}
