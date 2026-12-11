import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { OrchestrationDb } from '../../db/orchestration-db'
import '../../db/contract-constants'
import '../../db/messages/mailbox-routing-page'
import '../../db/dispatch-row-writer'
import '../../db/attempt-outcome-projection'
import { createRootDispatch } from '../../db/root-dispatch-test-fixture'
import { toSqliteUtcTimestamp } from '../../db/utc-timestamp'
import { WorkerTimeBudgetScheduler } from './worker-time-budget-scheduler'

const MINUTE = 60_000

/** A supervised worker started `startedAgoMinutes` ago, with `--budget-minutes` when given. */
function startWorker(
  db: OrchestrationDb,
  runId: string,
  handle: string,
  startedAgoMinutes: number,
  budgetMinutes?: number
): string {
  const taskId = db.createTask({ spec: `work for ${handle}`, runId }).id
  const dispatchId = createRootDispatch(db, taskId, handle).id
  db.db
    .prepare('UPDATE dispatch_contexts SET created_at = ? WHERE id = ?')
    .run(toSqliteUtcTimestamp(Date.now() - startedAgoMinutes * MINUTE), dispatchId)
  db.db
    .prepare(
      `INSERT INTO worker_dispatches (dispatch_id, state, stage, start_options)
       VALUES (?, 'ready', 'ready', ?)`
    )
    .run(dispatchId, JSON.stringify(budgetMinutes === undefined ? {} : { budgetMinutes }))
  return dispatchId
}

function budgetMail(db: OrchestrationDb): { from: unknown; to: unknown; priority: unknown }[] {
  return db.db
    .prepare(
      `SELECT from_handle, to_handle, priority FROM messages
        WHERE type = 'escalation' AND subject = 'Worker is over its time budget'
        ORDER BY sequence`
    )
    .all()
    .map((row) => ({ from: row.from_handle, to: row.to_handle, priority: row.priority }))
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  vi.setSystemTime(new Date('2026-03-01T12:00:00Z'))
})
afterEach(() => {
  vi.useRealTimers()
})

describe('worker time budgets', () => {
  it('tell the coordinator once per open worker past its budget, across a restart', () => {
    const db = new OrchestrationDb(':memory:')
    const run = db.createRun({
      objective: 'ship',
      coordinatorHandle: 'term_coordinator',
      coordinatorPaneKey: 'tab_coordinator:11111111-1111-4111-8111-111111111111'
    })
    const toRun = { to: `run:${run.id}`, priority: 'high' }
    // Passed its deadline while Orca was down; still inside it; settled in time; never budgeted.
    startWorker(db, run.id, 'term_overdue', 120, 30)
    startWorker(db, run.id, 'term_running', 0, 30)
    const settled = startWorker(db, run.id, 'term_settled', 0, 30)
    startWorker(db, run.id, 'term_unbudgeted', 120)
    db.db.prepare("UPDATE dispatch_contexts SET status = 'completed' WHERE id = ?").run(settled)
    const deps = { getDb: () => db, notify: () => {} }

    new WorkerTimeBudgetScheduler(deps).rearm()
    vi.advanceTimersByTime(0)
    expect(budgetMail(db)).toEqual([{ from: 'term_overdue', ...toRun }])

    vi.advanceTimersByTime(29 * MINUTE)
    expect(budgetMail(db)).toHaveLength(1)
    vi.advanceTimersByTime(MINUTE)
    expect(budgetMail(db)).toEqual([
      { from: 'term_overdue', ...toRun },
      { from: 'term_running', ...toRun }
    ])

    // A restart re-reads the same deadlines and finds both reports already in mail.
    new WorkerTimeBudgetScheduler(deps).rearm()
    vi.advanceTimersByTime(24 * 60 * MINUTE)
    expect(budgetMail(db)).toHaveLength(2)
    expect(vi.getTimerCount()).toBe(0)
  })
})
