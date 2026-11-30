/** Who waits for a sink's journal to bind: each runs once it is bound, and again on each rebind. */
export class StructuredAgentSessionBoundListeners {
  private readonly listeners = new Set<() => void>()

  constructor(
    private readonly bound: () => boolean,
    private readonly fail: (error: unknown) => void
  ) {}

  notify(): void {
    if (!this.bound()) {
      return
    }
    for (const listener of this.listeners) {
      try {
        listener()
      } catch (error) {
        this.fail(error)
      }
    }
  }

  add(listener: () => void, closed: boolean): () => void {
    if (!closed) {
      this.listeners.add(listener)
      if (this.bound()) {
        listener()
      }
    }
    return () => this.listeners.delete(listener)
  }

  clear(): void {
    this.listeners.clear()
  }
}
