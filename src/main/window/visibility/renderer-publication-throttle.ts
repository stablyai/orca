export type RendererPublicationThrottleTarget = {
  isDestroyed?: () => boolean
  setBackgroundThrottling: (allowed: boolean) => void
}

export class RendererPublicationThrottle {
  private readonly leasesByTarget = new Map<RendererPublicationThrottleTarget, number>()
  private readonly pendingRestores = new Map<
    RendererPublicationThrottleTarget,
    ReturnType<typeof setTimeout>
  >()
  private readonly observers = new Map<
    RendererPublicationThrottleTarget,
    Set<(leased: boolean) => void>
  >()

  isLeased(target: RendererPublicationThrottleTarget): boolean {
    return this.leasesByTarget.has(target)
  }

  /** Tells an owner when the target's first lease starts and its last one ends. */
  observe(
    target: RendererPublicationThrottleTarget,
    onChange: (leased: boolean) => void
  ): () => void {
    const observers = this.observers.get(target) ?? new Set()
    observers.add(onChange)
    this.observers.set(target, observers)
    return () => {
      observers.delete(onChange)
      if (observers.size === 0 && this.observers.get(target) === observers) {
        this.observers.delete(target)
      }
    }
  }

  acquire(target: RendererPublicationThrottleTarget): () => void {
    const pendingRestore = this.pendingRestores.get(target)
    if (pendingRestore !== undefined) {
      clearTimeout(pendingRestore)
      this.pendingRestores.delete(target)
    }
    const leaseCount = this.leasesByTarget.get(target) ?? 0
    if (leaseCount === 0) {
      target.setBackgroundThrottling(false)
      this.notify(target, true)
    }
    this.leasesByTarget.set(target, leaseCount + 1)
    let released = false
    return () => {
      if (released) {
        return
      }
      released = true
      const remaining = (this.leasesByTarget.get(target) ?? 1) - 1
      if (remaining > 0) {
        this.leasesByTarget.set(target, remaining)
        return
      }
      this.leasesByTarget.delete(target)
      this.notify(target, false)
      // Debugger detach drains promise callbacks inside native destruction, before isDestroyed flips.
      const restore = setTimeout(() => {
        this.pendingRestores.delete(target)
        this.restore(target)
      }, 0)
      this.pendingRestores.set(target, restore)
    }
  }

  private restore(target: RendererPublicationThrottleTarget): void {
    if (this.leasesByTarget.has(target)) {
      return
    }
    try {
      if (target.isDestroyed?.() === true) {
        return
      }
      // Electron >= 45 also replays a hide swallowed during the lease, so no capture (#73414).
      target.setBackgroundThrottling(true)
    } catch {
      // Native calls can also throw synchronously when the renderer is unavailable.
    }
  }

  private notify(target: RendererPublicationThrottleTarget, leased: boolean): void {
    for (const onChange of this.observers.get(target) ?? []) {
      onChange(leased)
    }
  }
}

// Share one process-wide owner so independent leases cannot re-throttle each other.
export const rendererPublicationThrottle = new RendererPublicationThrottle()
