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
  budgetMinutes?: number,
  state = 'ready',
  runtimeEpoch = 'this-run'
): string {
  const taskId = db.tasks.createTask({ spec: `work for ${handle}`, runId }).id
  const dispatchId = createRootDispatch(db, taskId, handle).id
  db.db
    .prepare('UPDATE dispatch_contexts SET created_at = ? WHERE id = ?')
    .run(toSqliteUtcTimestamp(Date.now() - startedAgoMinutes * MINUTE), dispatchId)
  db.db
    .prepare(
      `INSERT INTO worker_dispatches (dispatch_id, runtime_epoch, state, stage, start_options)
       VALUES (?, ?, ?, 'ready', ?)`
    )
    .run(
      dispatchId,
      runtimeEpoch,
      state,
      JSON.stringify(budgetMinutes === undefined ? {} : { budgetMinutes })
    )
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
  it('tell the coordinator once per open worker past its budget, across a restart', async () => {
    const db = new OrchestrationDb(':memory:')
    const run = db.runs.createRun({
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
    // A stop under way reports for itself; one left unconfirmed may still be running.
    startWorker(db, run.id, 'term_stopping', 120, 30, 'stopping')
    startWorker(db, run.id, 'term_stop_unknown', 120, 30, 'stop_unknown')
    // A restart cut this stop, so nothing else will report how it ended.
    startWorker(db, run.id, 'term_stop_cut', 120, 30, 'stopping', 'earlier-run')
    db.db.prepare("UPDATE dispatch_contexts SET status = 'completed' WHERE id = ?").run(settled)
    const deps = { getDb: () => db, runtimeId: 'this-run', notify: () => {} }

    new WorkerTimeBudgetScheduler(deps).rearm()
    await vi.advanceTimersByTimeAsync(0)
    const overdue = [
      { from: 'term_overdue', ...toRun },
      { from: 'term_stop_unknown', ...toRun },
      { from: 'term_stop_cut', ...toRun }
    ]
    expect(budgetMail(db)).toEqual(overdue)

    await vi.advanceTimersByTimeAsync(29 * MINUTE)
    expect(budgetMail(db)).toHaveLength(3)
    await vi.advanceTimersByTimeAsync(MINUTE)
    expect(budgetMail(db)).toEqual([...overdue, { from: 'term_running', ...toRun }])

    // A restart re-reads the same deadlines and finds the reports already in mail.
    db.db
      .prepare(
        "UPDATE worker_dispatches SET state = 'stopped' WHERE state = 'stopping' AND runtime_epoch = 'this-run'"
      )
      .run()
    db.db
      .prepare(
        `UPDATE dispatch_contexts SET status = 'failed'
          WHERE id IN (SELECT dispatch_id FROM worker_dispatches WHERE state = 'stopped')`
      )
      .run()
    new WorkerTimeBudgetScheduler(deps).rearm()
    await vi.advanceTimersByTimeAsync(24 * 60 * MINUTE)
    expect(budgetMail(db)).toHaveLength(4)
    // The database keeps an idle timer of its own while open.
    db.close()
    expect(vi.getTimerCount()).toBe(0)
  })
})
