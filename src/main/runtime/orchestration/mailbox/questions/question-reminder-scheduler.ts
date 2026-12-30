import { onHostShutdown } from '../../../../host/host-shutdown-state'
import type { OrchestrationDb } from '../../db/orchestration-db'
import type { QuestionReminder } from './question-reminder-mail'

/** A deadline requests an ordinary decision with fresh facts. Holds never consume an attempt. */
export class QuestionReminderScheduler {
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>()
  private readonly offClose: () => void
  private readonly offShutdown?: () => void
  private stopped = false

  constructor(
    private readonly db: OrchestrationDb,
    private readonly request: (taker: string) => void,
    private readonly notify: (mailbox: string) => void
  ) {
    this.offClose = db.onClose(() => this.stop())
    this.offShutdown = onHostShutdown(() => this.stop())
  }

  get onReminder(): ((mailbox: string) => void) | undefined {
    return this.stopped ? undefined : this.notify
  }

  schedule(taker: string, questions: readonly { reminder?: QuestionReminder }[]): void {
    if (this.stopped) {
      return
    }
    clearTimeout(this.timers.get(taker))
    this.timers.delete(taker)
    let next = Infinity
    const now = Date.now()
    for (const { reminder } of questions) {
      if (reminder) {
        const delay = reminder.dueAt - now
        next = Math.min(next, delay > 0 ? delay : this.db.questionReminderIntervalMs)
      }
    }
    if (next === Infinity) {
      return
    }
    const timer = setTimeout(
      () => {
        this.timers.delete(taker)
        this.request(taker)
      },
      Math.min(next, 2 ** 31 - 1)
    )
    timer.unref()
    this.timers.set(taker, timer)
  }

  stop(): void {
    this.stopped = true
    this.offClose()
    this.offShutdown?.()
    for (const timer of this.timers.values()) {
      clearTimeout(timer)
    }
    this.timers.clear()
  }
}
