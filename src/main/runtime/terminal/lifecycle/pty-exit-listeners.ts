type PtyExitListenersHost = {
  hasRecord(ptyId: string): boolean
  isKnownExited(ptyId: string): boolean
  getLifecycleGeneration(ptyId: string): number
}

/** Who waits for a PTY's exit, told once each. */
export class PtyExitListeners {
  private readonly listenersByPtyId = new Map<string, Set<() => void>>()

  constructor(private readonly host: PtyExitListenersHost) {}

  subscribe(ptyId: string, listener: () => void): () => void {
    const lifecycleGeneration = this.host.getLifecycleGeneration(ptyId)
    if (this.host.isKnownExited(ptyId)) {
      listener()
      return () => {}
    }
    let listeners = this.listenersByPtyId.get(ptyId)
    if (!listeners) {
      listeners = new Set()
      this.listenersByPtyId.set(ptyId, listeners)
    }
    let active = true
    const unsubscribe = (): void => {
      if (!active) {
        return
      }
      active = false
      listeners!.delete(listener)
      if (listeners!.size === 0 && this.listenersByPtyId.get(ptyId) === listeners) {
        this.listenersByPtyId.delete(ptyId)
      }
    }
    listeners.add(listener)
    if (
      this.host.getLifecycleGeneration(ptyId) !== lifecycleGeneration ||
      this.host.isKnownExited(ptyId)
    ) {
      unsubscribe()
      listener()
    }
    return unsubscribe
  }

  /** Resolves once a registered PTY's exit reaches its runtime record; false on timeout. */
  waitForRecord(ptyId: string, timeoutMs: number): Promise<boolean> {
    if (!this.host.hasRecord(ptyId) || this.host.isKnownExited(ptyId)) {
      return Promise.resolve(true)
    }
    return new Promise((resolve) => {
      let unsubscribe = (): void => {}
      const timer = setTimeout(
        () => {
          unsubscribe()
          resolve(false)
        },
        Math.max(0, timeoutMs)
      )
      timer.unref?.()
      unsubscribe = this.subscribe(ptyId, () => {
        clearTimeout(timer)
        resolve(true)
      })
    })
  }

  notify(ptyId: string): void {
    const listeners = this.listenersByPtyId.get(ptyId)
    if (!listeners) {
      return
    }
    this.listenersByPtyId.delete(ptyId)
    for (const listener of listeners) {
      try {
        listener()
      } catch {
        // A subscriber cannot change exit cleanup for other waiters.
      }
    }
  }
}
