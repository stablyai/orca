/** The user's cancels of a pane's automatic resumes, so an attempt begun before one never dispatches or retries. */
export class ChatAgentRestartCancels {
  private readonly counts = new Map<string, number>()
  /** Cancelled after its attempt was dispatched: that attempt's failure ends retrying too. */
  private readonly dispatched = new Set<string>()

  cancel(paneKey: string, attemptDispatched: boolean): void {
    this.counts.set(paneKey, (this.counts.get(paneKey) ?? 0) + 1)
    if (attemptDispatched) {
      this.dispatched.add(paneKey)
    }
  }

  /** True until the next cancel of this pane. */
  uncancelled(paneKey: string): () => boolean {
    const at = this.counts.get(paneKey) ?? 0
    return () => (this.counts.get(paneKey) ?? 0) === at
  }

  /** Whether the dispatched attempt was cancelled; settles it either way. */
  takeDispatched(paneKey: string): boolean {
    return this.dispatched.delete(paneKey)
  }

  forget(paneKey: string): void {
    this.counts.delete(paneKey)
    this.dispatched.delete(paneKey)
  }
}
