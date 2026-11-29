/** Short coalesce window for bulk streaming item-step bursts across concurrent sessions. */
export const JOURNAL_SQL_COALESCE_WINDOW_MS = 16

/**
 * Page cache budget (64 MiB) for the single journal SQL writer connection.
 * Negative values tell SQLite to interpret the cache size in KiB; idleShrinkTimer trims on idle.
 */
export const JOURNAL_SQL_WRITER_CACHE_SIZE_KIB = -65536

export type JournalSqlWriterSchedulerOptions = {
  coalesceWindowMs?: number
  now?: () => number
  canDrain: () => boolean
  canCoalesce: () => boolean
  headReceivedAt: () => number | undefined
  onDrain: () => Promise<void>
  onIdle?: () => void
}

type SchedulerState = 'idle' | 'coalescing' | 'immediate' | 'draining'

/**
 * Serializes writer drains and briefly coalesces unfilled bulk streaming batches while flushing
 * immediately whenever any urgent, barrier, control, close, or batch-capped request arrives.
 */
export class JournalSqlWriterScheduler {
  private readonly coalesceWindowMs: number
  private readonly now: () => number
  private state: SchedulerState = 'idle'
  private coalesceTimer: ReturnType<typeof setTimeout> | undefined

  constructor(private readonly options: JournalSqlWriterSchedulerOptions) {
    this.coalesceWindowMs = options.coalesceWindowMs ?? JOURNAL_SQL_COALESCE_WINDOW_MS
    this.now = options.now ?? (() => performance.now())
  }

  get isActive(): boolean {
    return this.state !== 'idle'
  }

  /** Called after enqueuing or promoting requests. */
  schedule(): void {
    if (this.state === 'draining' || this.state === 'immediate') {
      return
    }
    if (!this.options.canDrain()) {
      this.clearCoalesceTimer()
      this.state = 'idle'
      return
    }
    if (this.state === 'coalescing') {
      if (!this.options.canCoalesce()) {
        this.clearCoalesceTimer()
        this.scheduleImmediate()
      }
      return
    }
    this.armNext()
  }

  clear(): void {
    this.clearCoalesceTimer()
    if (this.state === 'coalescing') {
      this.state = 'idle'
    }
  }

  private armNext(): void {
    if (this.coalesceWindowMs > 0 && this.options.canCoalesce()) {
      const headAt = this.options.headReceivedAt()
      const elapsed = headAt === undefined ? 0 : Math.max(0, this.now() - headAt)
      const delayMs = Math.ceil(this.coalesceWindowMs - elapsed)
      if (delayMs > 0) {
        this.state = 'coalescing'
        this.coalesceTimer = setTimeout(() => {
          this.coalesceTimer = undefined
          if (this.state !== 'coalescing') {
            return
          }
          void this.runDrain()
        }, delayMs)
        this.coalesceTimer.unref?.()
        return
      }
    }
    this.scheduleImmediate()
  }

  private scheduleImmediate(): void {
    this.state = 'immediate'
    setImmediate(() => {
      if (this.state !== 'immediate') {
        return
      }
      void this.runDrain()
    })
  }

  private async runDrain(): Promise<void> {
    this.state = 'draining'
    try {
      await this.options.onDrain()
    } finally {
      this.state = 'idle'
      if (this.options.canDrain()) {
        this.armNext()
      } else {
        this.options.onIdle?.()
      }
    }
  }

  private clearCoalesceTimer(): void {
    if (this.coalesceTimer !== undefined) {
      clearTimeout(this.coalesceTimer)
      this.coalesceTimer = undefined
    }
  }
}
