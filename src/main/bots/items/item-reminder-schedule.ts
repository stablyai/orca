import { DEFAULT_STRUCTURED_MAIL_START_RETRY_DELAYS_MS } from '../../runtime/orchestration/mailbox/structured-mail/structured-mail-start-retry'
import type { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'

// The host limits timer retries, not the lifetime of the durable reminder.
export class ItemReminderRetries {
  private readonly retries = new Map<string, { attempts: number; due: number; sessionId: string }>()

  get pending() {
    return this.retries.size > 0
  }

  reset(sessionId?: string) {
    for (const [mail, retry] of this.retries) {
      if (!sessionId || retry.sessionId === sessionId) {
        this.retries.delete(mail)
      }
    }
  }

  attempt(mail: string, sessionId: string, now: number) {
    const prior = this.retries.get(mail)
    if (prior && prior.due > now) {
      return false
    }
    const attempts = prior?.attempts ?? 0
    const delay = DEFAULT_STRUCTURED_MAIL_START_RETRY_DELAYS_MS[attempts]
    this.retries.set(mail, { sessionId, attempts: attempts + 1, due: now + (delay ?? Infinity) })
    return true
  }

  next(db: OrchestrationDb, bot: string) {
    const rows = db.db
      .prepare(
        "SELECT mail,due FROM item_reminders WHERE bot=? AND verification='pending_verification' AND delivery IN ('waiting','wake_pending')"
      )
      .all(bot)
    const pending = new Set<string>()
    let next = Infinity
    for (const row of rows) {
      const mail = String(row.mail)
      pending.add(mail)
      next = Math.min(next, this.retries.get(mail)?.due ?? Number(row.due))
    }
    for (const mail of this.retries.keys()) {
      if (!pending.has(mail)) {
        this.retries.delete(mail)
      }
    }
    return Number.isFinite(next) ? next : undefined
  }
}

/** Coalesce commits during recovery. Leave no timer behind when the queue is empty. */
export class ItemReminderSchedule {
  private timer?: ReturnType<typeof setTimeout>
  private running = false
  private requested = false
  private stopped = false
  private backoff = 1000

  constructor(private readonly drain: () => Promise<number | undefined>) {}

  request() {
    if (this.stopped) {
      return
    }
    if (this.running) {
      this.requested = true
      return
    }
    this.schedule(0)
  }

  stop() {
    this.stopped = true
    clearTimeout(this.timer)
  }

  private schedule(delay: number) {
    clearTimeout(this.timer)
    this.timer = setTimeout(() => void this.run(), Math.min(delay, 2147483647))
    this.timer.unref()
  }

  private async run() {
    this.running = true
    let due: number | undefined
    try {
      due = await this.drain()
    } catch {
      console.warn('[bots] Item reminder recovery failed')
      due = 0
    } finally {
      this.running = false
    }
    if (this.stopped) {
      return
    }
    if (this.requested) {
      this.requested = false
      this.schedule(0)
    } else if (due !== undefined && due <= Date.now()) {
      this.schedule(this.backoff)
      this.backoff = Math.min(this.backoff * 2, 60000)
    } else {
      this.backoff = 1000
      if (due !== undefined) {
        this.schedule(due - Date.now())
      }
    }
  }
}
