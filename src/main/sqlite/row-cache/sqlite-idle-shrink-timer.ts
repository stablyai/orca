import type SyncDatabase from '../sync-database'

const DEFAULT_IDLE_SHRINK_MS = 10_000

export class SqliteIdleShrinkTimer {
  private timer: ReturnType<typeof setTimeout> | null = null

  constructor(private readonly delayMs = DEFAULT_IDLE_SHRINK_MS) {}

  clear(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer)
      this.timer = null
    }
  }

  schedule(getDb: () => SyncDatabase | null): void {
    this.clear()
    this.timer = setTimeout(() => {
      this.timer = null
      const db = getDb()
      if (!db || db.isTransaction) {
        return
      }
      try {
        db.pragma('shrink_memory')
      } catch {
        // Best-effort release of idle SQLite page cache.
      }
    }, this.delayMs)
    const timer: number | { unref?: () => void } = this.timer
    if (typeof timer !== 'number') {
      timer.unref?.()
    }
  }
}
