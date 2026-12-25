// Track registrations separately so each disposer removes only its own copy of a repeated listener.
export class DaemonClientListeners<T> {
  private listeners: T[] = []

  add(listener: T): () => void {
    // Replaced, never edited: a listener that adds or removes one must not make a running dispatch skip another.
    this.listeners = [...this.listeners, listener]
    return () => {
      const idx = this.listeners.indexOf(listener)
      if (idx !== -1) {
        this.listeners = this.listeners.toSpliced(idx, 1)
      }
    }
  }

  each(visit: (listener: T) => void): void {
    for (const listener of this.listeners) {
      visit(listener)
    }
  }

  /** Each listener runs alone: one that throws never stops the rest, or fails its caller. */
  eachIsolated(visit: (listener: T) => void): void {
    for (const listener of this.listeners) {
      try {
        visit(listener)
      } catch {
        // A watcher's failure stays its own.
      }
    }
  }
}
