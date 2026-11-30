import type SyncDatabase from '../sync-database'

const DEFAULT_IDLE_SHRINK_MS = 30_000

function unrefTimer(timer: number | { unref?: () => void }): void {
  if (typeof timer !== 'number') {
    timer.unref?.()
  }
}

export class SqliteIdleShrinkTimer {
  private timer: ReturnType<typeof setTimeout> | null = null
  private lastActivityAt = 0
  private getDb: (() => SyncDatabase | null) | null = null

  constructor(private readonly delayMs = DEFAULT_IDLE_SHRINK_MS) {}

  clear(): void {
    this.getDb = null
    if (this.timer !== null) {
      clearTimeout(this.timer)
      this.timer = null
    }
  }

  schedule(getDb: () => SyncDatabase | null): void {
    this.getDb = getDb
    this.lastActivityAt = Date.now()
    if (this.timer !== null) {
      return
    }
    this.arm(this.delayMs)
  }

  private arm(delayMs: number): void {
    this.timer = setTimeout(() => {
      this.timer = null
      const getDb = this.getDb
      if (!getDb) {
        return
      }
      const remaining = this.delayMs - (Date.now() - this.lastActivityAt)
      if (remaining > 0) {
        this.arm(Math.min(remaining, this.delayMs))
        return
      }
      this.getDb = null
      const db = getDb()
      if (!db || db.isTransaction) {
        return
      }
      try {
        db.pragma('shrink_memory')
      } catch {
        // Best-effort release of idle SQLite page cache.
      }
    }, delayMs)
    unrefTimer(this.timer)
  }
}
