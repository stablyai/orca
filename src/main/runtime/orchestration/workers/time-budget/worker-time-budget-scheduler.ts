import type { OrchestrationDb } from '../../db/orchestration-db'
import type { OpenWorkerTimeBudget } from '../../db/worker-dispatch/open-worker-time-budgets'
import { orchestrationReader } from '../../db/reader-worker/orchestration-reader-client'
import {
  reportWorkerTimeBudgetOverrun,
  workerTimeBudgetReportId,
  type WorkerTimeBudgetReportDeps
} from './worker-time-budget-report'

const MAX_TIMER_DELAY_MS = 2_147_483_647
/** How soon a report that could not be stored is tried again. */
const RETRY_MS = 5 * 60_000

export type WorkerTimeBudgetDeps = WorkerTimeBudgetReportDeps & {
  getDb: () => OrchestrationDb | null
}

/** One timer for the nearest `worker-start --budget-minutes` deadline. Deadlines live in the
 *  database, so a restart re-arms from it and a deadline that passed while Orca was down fires at once. */
export class WorkerTimeBudgetScheduler {
  private timer: ReturnType<typeof setTimeout> | undefined
  private passing = false
  private passRequested = false
  private stopped = false
  /** When each owed report is due: its deadline, or its next try. */
  private dueAt = new Map<string, number>()

  constructor(
    private readonly deps: WorkerTimeBudgetDeps,
    private readonly now: () => number = Date.now
  ) {}

  /** The database's services started: checks budgets, again after a `stop`. */
  start(): void {
    this.stopped = false
    this.rearm()
  }

  /** Quit has begun: a pending read or a late worker start must not send mail any more. */
  stop(): void {
    this.stopped = true
    clearTimeout(this.timer)
  }

  /** Never throws: a worker start calls it, and a failed read must not fail the start. */
  rearm(): void {
    this.passRequested = true
    if (!this.passing) {
      this.passing = true
      void this.passWhileRequested()
    }
  }

  /** One pass at a time; a budget added during a pass gets another after it. */
  private async passWhileRequested(): Promise<void> {
    while (this.passRequested) {
      this.passRequested = false
      await this.pass()
    }
    this.passing = false
  }

  /** Reports every budget that is due, then arms the timer for the next one. */
  private async pass(): Promise<void> {
    clearTimeout(this.timer)
    const db = this.openDb()
    if (!db) {
      return
    }
    try {
      const open = await orchestrationReader().read(db, 'openWorkerTimeBudgets', {})
      if (this.openDb() === db) {
        this.armAt(this.reportDue(db, open))
      }
    } catch (error) {
      // A database closed under the read owes nothing here: opening one again re-arms.
      if (this.openDb() === db) {
        console.warn('[orchestration] worker time budgets could not be checked', error)
        this.armAt(this.now() + RETRY_MS)
      }
    }
  }

  private openDb(): OrchestrationDb | null {
    return this.stopped ? null : this.deps.getDb()
  }

  private armAt(next: number | null): void {
    if (next === null) {
      return
    }
    this.timer = setTimeout(
      () => this.rearm(),
      Math.min(Math.max(0, next - this.now()), MAX_TIMER_DELAY_MS)
    )
    this.timer.unref?.()
  }

  /** Returns when the next report is due, or null when none is owed. A worker whose stop is under
   *  way stays owed and is looked at again, in case the stop ends unconfirmed. */
  private reportDue(db: OrchestrationDb, open: readonly OpenWorkerTimeBudget[]): number | null {
    const now = this.now()
    const owed = new Map<string, number>()
    for (const budget of open) {
      if (db.inbox.getMessageById(workerTimeBudgetReportId(budget.dispatchId))) {
        continue
      }
      let dueAt = Math.max(budget.deadlineMs, this.dueAt.get(budget.dispatchId) ?? 0)
      if (dueAt <= now) {
        if (reportWorkerTimeBudgetOverrun(db, budget, this.deps, now) === 'sent') {
          continue
        }
        dueAt = now + RETRY_MS
      }
      owed.set(budget.dispatchId, dueAt)
    }
    this.dueAt = owed
    return owed.size > 0 ? Math.min(...owed.values()) : null
  }
}
