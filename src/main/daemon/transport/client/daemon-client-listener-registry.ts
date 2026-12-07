// Track registrations separately so each disposer removes only its own copy of a repeated listener.
export class DaemonClientListeners<T> {
  private listeners: T[] = []

  add(listener: T): () => void {
    this.listeners.push(listener)
    return () => {
      const idx = this.listeners.indexOf(listener)
      if (idx !== -1) {
        this.listeners.splice(idx, 1)
      }
    }
  }

  each(visit: (listener: T) => void): void {
    // Match EventEmitter: membership is fixed for this emission, including removals and additions.
    const snapshot = [...this.listeners]
    for (const listener of snapshot) {
      visit(listener)
    }
  }

  /** Each listener runs alone: one that throws never stops the rest, or fails its caller. */
  eachIsolated(visit: (listener: T) => void): void {
    const snapshot = [...this.listeners]
    for (const listener of snapshot) {
      try {
        visit(listener)
      } catch {
        // A watcher's failure stays its own.
      }
    }
  }
}

/** Grants subscribe once; retire before cleanup so replacement connections cannot adopt them. */
export class DaemonConnectionRetirement {
  private readonly listeners = new Set<() => void>()

  add(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  retire(): void {
    const pending = [...this.listeners]
    this.listeners.clear()
    for (const listener of pending) {
      try {
        listener()
      } catch {}
    }
  }
}
