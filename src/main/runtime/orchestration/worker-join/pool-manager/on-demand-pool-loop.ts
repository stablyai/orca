const TICK_MS = 5_000
/** Nothing waits, starts or changes: the next look comes later and later, up to this. */
const QUIET_TICK_MAX_MS = 30_000

/** The on-demand pools' reconcile loop: often while pods move, backing off while quiet. A rejected
 *  tick is logged and the loop goes on; stop() ends it, letting a tick under way finish. */
export class PoolReconcileLoop<R> {
  private timer: ReturnType<typeof setTimeout> | null = null
  private delayMs = TICK_MS
  private runtime: R | null = null

  /** tick: true while pods move. */
  constructor(private readonly tick: (runtime: R) => Promise<boolean>) {}

  start(runtime: R): void {
    this.runtime = runtime
    if (!this.timer) {
      this.schedule(runtime)
    }
  }

  stop(): void {
    this.runtime = null
    clearTimeout(this.timer ?? undefined)
    this.timer = null
  }

  /** A new start: look now, and keep looking often while it waits. */
  kick(): void {
    this.delayMs = TICK_MS
    if (this.runtime) {
      void this.tick(this.runtime).catch(logTickFailure)
    }
  }

  private schedule(runtime: R): void {
    this.timer = setTimeout(() => {
      this.timer = null
      void this.tick(runtime)
        .then((moving) => {
          this.delayMs = moving ? TICK_MS : Math.min(this.delayMs * 2, QUIET_TICK_MAX_MS)
        })
        .catch(logTickFailure)
        .finally(() => {
          // Stopped, restarted for another runtime, or already re-armed by a start meanwhile.
          if (this.runtime === runtime && !this.timer) {
            this.schedule(runtime)
          }
        })
    }, this.delayMs)
    this.timer.unref?.()
  }
}

function logTickFailure(error: unknown): void {
  console.warn('[worker-pool] on-demand pool tick failed:', error)
}
