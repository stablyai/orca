import type SyncDatabase from '../sync-database'

const DEFAULT_IDLE_SHRINK_MS = 30_000

function unrefTimer(timer: number | { unref?: () => void }): void {
  if (typeof timer !== 'number') {
    timer.unref?.()
  }
}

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
    unrefTimer(this.timer)
  }
}
