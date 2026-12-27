/**
 * A client-host lease is a holding stream: while open, the host counts it as use and never idle-stops.
 * A WSL host is the exception: its lease declares itself idle-passive, so only the lease's commands
 * and file requests count there, and the host can stop with the lease open.
 * Release a lease that has hosted nothing for this long; the next page, contact or server ask reopens it.
 * Below the 5 minute idle exit, so a host that counts the lease stops about 7 minutes after its last
 * page, yet long enough that closing a tab and opening another does not churn the lease.
 */
export const BROWSER_CLIENT_HOST_IDLE_RELEASE_MS = 2 * 60_000

type BrowserClientHostIdleReleaseOptions = {
  release(environmentId: string, token: symbol): void
  idleMs?: number
}

/**
 * One-shot per environment, re-armed by every start and every settled command, retirement or
 * inventory refresh; nothing ticks while a host is busy or gone. Each arm gets a fresh token so a
 * release already queued behind newer activity can tell it is stale.
 */
export class BrowserClientHostIdleRelease {
  private readonly timers = new Map<
    string,
    { token: symbol; timer: ReturnType<typeof setTimeout> }
  >()
  private readonly idleMs: number
  private disposed = false

  constructor(private readonly options: BrowserClientHostIdleReleaseOptions) {
    this.idleMs = options.idleMs ?? BROWSER_CLIENT_HOST_IDLE_RELEASE_MS
  }

  /** Activity just settled: restart the environment's idle clock. */
  arm(environmentId: string): void {
    if (this.disposed) {
      return
    }
    this.cancel(environmentId)
    const token = Symbol(environmentId)
    const timer = setTimeout(() => {
      if (this.timers.get(environmentId)?.token === token) {
        this.options.release(environmentId, token)
      }
    }, this.idleMs)
    timer.unref?.()
    this.timers.set(environmentId, { token, timer })
  }

  /** True only while the clock that fired is still the newest: no activity settled since. */
  isDue(environmentId: string, token: symbol): boolean {
    return this.timers.get(environmentId)?.token === token
  }

  cancel(environmentId: string): void {
    const armed = this.timers.get(environmentId)
    if (armed) {
      clearTimeout(armed.timer)
      this.timers.delete(environmentId)
    }
  }

  dispose(): void {
    this.disposed = true
    for (const { timer } of this.timers.values()) {
      clearTimeout(timer)
    }
    this.timers.clear()
  }
}
