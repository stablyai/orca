import type { OrchestrationDb } from '../../db/orchestration-db'
import {
  listOpenWorkerTimeBudgets,
  reportWorkerTimeBudgetOverrun,
  workerTimeBudgetReportId
} from './worker-time-budget-report'

const MAX_TIMER_DELAY_MS = 2_147_483_647
/** How soon a report that could not be stored is tried again. */
const RETRY_MS = 5 * 60_000

export type WorkerTimeBudgetDeps = {
  getDb: () => OrchestrationDb | null
  notify: (handle: string, messageType: string) => void
}

const schedulerByRuntime = new WeakMap<object, WorkerTimeBudgetScheduler>()

// Keyed by runtime, not a field: the database can open while the runtime is still constructing.
export function getWorkerTimeBudgetScheduler(
  runtime: object,
  deps: WorkerTimeBudgetDeps
): WorkerTimeBudgetScheduler {
  let scheduler = schedulerByRuntime.get(runtime)
  if (!scheduler) {
    scheduler = new WorkerTimeBudgetScheduler(deps)
    schedulerByRuntime.set(runtime, scheduler)
  }
  return scheduler
}

/** One timer for the nearest `worker-start --budget-minutes` deadline. Deadlines live in the
 *  database, so a restart re-arms from it and a deadline that passed while Orca was down fires at once. */
export class WorkerTimeBudgetScheduler {
  private timer: ReturnType<typeof setTimeout> | undefined
  private timerDeadlineMs: number | undefined
  /** Reports that could not be stored, and when each is tried again. */
  private readonly retryAt = new Map<string, number>()

  constructor(
    private readonly deps: WorkerTimeBudgetDeps,
    private readonly now: () => number = Date.now
  ) {}

  rearm(): void {
    const db = this.deps.getDb()
    const next = db ? this.nextDeadlineMs(db) : null
    if (this.timer && this.timerDeadlineMs === next) {
      return
    }
    this.clear()
    if (next !== null) {
      this.armAt(next)
    }
  }

  private armAt(next: number): void {
    const timer = setTimeout(
      () => {
        if (this.timer !== timer) {
          return
        }
        this.timer = undefined
        this.timerDeadlineMs = undefined
        this.reportDue()
      },
      Math.min(Math.max(0, next - this.now()), MAX_TIMER_DELAY_MS)
    )
    timer.unref?.()
    this.timer = timer
    this.timerDeadlineMs = next
  }

  reportDue(): void {
    try {
      const db = this.deps.getDb()
      if (!db) {
        this.clear()
        return
      }
      const now = this.now()
      for (const budget of this.owed(db)) {
        if (Math.max(budget.deadlineMs, this.retryAt.get(budget.dispatchId) ?? 0) > now) {
          continue
        }
        const outcome = reportWorkerTimeBudgetOverrun(db, budget, this.deps.notify, now)
        // Anything but a stored report is looked at again later, never in a tight loop.
        if (outcome === 'sent') {
          this.retryAt.delete(budget.dispatchId)
        } else {
          this.retryAt.set(budget.dispatchId, now + RETRY_MS)
        }
      }
      this.rearm()
    } catch (error) {
      console.warn('[orchestration] reporting worker time budgets failed', error)
      // The deadlines are still owed: read them again later.
      this.clear()
      this.armAt(this.now() + RETRY_MS)
    }
  }

  clear(): void {
    if (this.timer) {
      clearTimeout(this.timer)
    }
    this.timer = undefined
    this.timerDeadlineMs = undefined
  }

  /** Open budgets with no report yet, leaving out workers being stopped; a worker no longer
   *  owed one drops its retry. */
  private owed(db: OrchestrationDb) {
    const owed = listOpenWorkerTimeBudgets(db).filter(
      (budget) =>
        !db.isWorkerStopRequested(budget.dispatchId) &&
        !db.getMessageById(workerTimeBudgetReportId(budget.dispatchId))
    )
    const ids = new Set(owed.map((budget) => budget.dispatchId))
    for (const id of this.retryAt.keys()) {
      if (!ids.has(id)) {
        this.retryAt.delete(id)
      }
    }
    return owed
  }

  private nextDeadlineMs(db: OrchestrationDb): number | null {
    const deadlines = this.owed(db).map((budget) =>
      Math.max(budget.deadlineMs, this.retryAt.get(budget.dispatchId) ?? 0)
    )
    return deadlines.length > 0 ? Math.min(...deadlines) : null
  }
}
