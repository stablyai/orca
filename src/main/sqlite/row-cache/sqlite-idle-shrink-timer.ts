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
  private scheduledFireAt = 0
  private quietWindowMs: number
  private getDb: (() => SyncDatabase | null) | null = null

  constructor(private readonly delayMs = DEFAULT_IDLE_SHRINK_MS) {
    this.quietWindowMs = delayMs
  }

  clear(): void {
    this.getDb = null
    this.scheduledFireAt = 0
    if (this.timer !== null) {
      clearTimeout(this.timer)
      this.timer = null
    }
  }

  /** Rearms once on the first unsuppressed query after idle without churning timers while already armed. */
  noteActivity(getDb: () => SyncDatabase | null): void {
    if (this.timer === null) {
      this.schedule(getDb)
    }
  }

  schedule(getDb: () => SyncDatabase | null, delayMs = this.delayMs): void {
    const now = Date.now()
    this.getDb = getDb
    this.lastActivityAt = now
    const nextWindow = Math.max(0, delayMs)
    const shouldRearm =
      this.timer === null ||
      nextWindow <= 0 ||
      (this.quietWindowMs <= 0 && nextWindow > 0) ||
      now + nextWindow < this.scheduledFireAt
    this.quietWindowMs = nextWindow
    if (!shouldRearm) {
      return
    }
    if (this.timer !== null) {
      clearTimeout(this.timer)
      this.timer = null
    }
    this.arm(nextWindow, now)
  }

  private arm(delayMs: number, now = Date.now()): void {
    this.scheduledFireAt = now + delayMs
    this.timer = setTimeout(() => {
      this.timer = null
      this.scheduledFireAt = 0
      const getDb = this.getDb
      if (!getDb) {
        return
      }
      const db = getDb()
      if (!db) {
        this.getDb = null
        return
      }
      const firedAt = Date.now()
      const lastActivity = Math.max(this.lastActivityAt, db.lastActivityAt ?? 0)
      const remaining = this.quietWindowMs - (firedAt - lastActivity)
      if (remaining > 0) {
        this.arm(Math.min(remaining, this.quietWindowMs), firedAt)
        return
      }
      if (db.isTransaction) {
        this.arm(this.quietWindowMs > 0 ? this.quietWindowMs : 1_000, firedAt)
        return
      }
      this.getDb = null
      try {
        db.pragma('shrink_memory')
      } catch {
        // Best-effort release of idle SQLite page cache.
      }
    }, delayMs)
    unrefTimer(this.timer)
  }
}
