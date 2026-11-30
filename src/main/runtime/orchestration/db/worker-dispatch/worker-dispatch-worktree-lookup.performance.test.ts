// Fleet-scale stall fix (#51980): workspaceMadeForWorker previously scanned all worker_dispatches rows with
// json_valid/json_extract on the Electron main thread. Guards that both branches seek via index.
import { afterEach, describe, expect, it } from 'vitest'
import { OrchestrationDb } from '../orchestration-db'
import {
  WORKSPACE_MADE_FOR_WORKER_SQL,
  workspaceMadeForWorker
} from '../../../rpc/methods/orchestration/worker/release/chat-worker-release-sleep'
import { WORKSPACE_HOLDERS_SQL } from './worker-workspace-exclusivity'

function planDetails(db: OrchestrationDb, sql: string, ...params: string[]): string[] {
  return db.db
    .prepare(`EXPLAIN QUERY PLAN ${sql}`)
    .all(...params)
    .map((row) => String(row.detail ?? ''))
}

describe('worker_dispatches worktree lookup performance contract', () => {
  const dbs: OrchestrationDb[] = []
  afterEach(() => dbs.splice(0).forEach((db) => db.close()))

  it('seeks worker_dispatches and remote_dispatch_attachments by worktree index without table scans', () => {
    const db = new OrchestrationDb(':memory:')
    dbs.push(db)

    const insertWorker = db.db.prepare(
      `INSERT INTO worker_dispatches (dispatch_id, state, worktree_id, effects, start_options)
       VALUES (?, 'succeeded', ?, ?, ?)`
    )
    const run = db.createRun({
      objective: 'perf-fixture',
      coordinatorHandle: 'coord',
      coordinatorPaneKey: null
    })
    for (let i = 0; i < 100; i += 1) {
      const wtId = `repo::/wt/${i}`
      const effects = JSON.stringify([{ kind: 'worktree', id: wtId, action: 'created_child' }])
      if (i % 2 === 0) {
        insertWorker.run(`ctx_${i}`, wtId, effects, '{}')
      } else {
        insertWorker.run(`ctx_${i}`, null, effects, JSON.stringify({ resolvedWorktreeId: wtId }))
      }
    }
    const targetTask = db.createTask({ runId: run.id, spec: 'owned' })
    const targetDispatch = db.createDispatchContext({
      taskId: targetTask.id,
      assigneeHandle: 'worker-1',
      creator: { kind: 'system' },
      maxDepth: 4
    })
    const targetWt = 'repo::/wt/target'
    insertWorker.run(
      targetDispatch.id,
      null,
      JSON.stringify([{ kind: 'worktree', id: targetWt, action: 'created_child' }]),
      JSON.stringify({ resolvedWorktreeId: targetWt })
    )

    const details = planDetails(db, WORKSPACE_MADE_FOR_WORKER_SQL, targetWt, targetWt)

    expect(details).toContain(
      'SEARCH worker_dispatches USING INDEX idx_worker_dispatches_worktree (<expr>=?)'
    )
    expect(details).toContain(
      'SEARCH remote_dispatch_attachments USING INDEX idx_remote_dispatch_attachments_worktree (worktree_id=?)'
    )
    expect(details.some((line) => line.startsWith('SCAN '))).toBe(false)

    // Correctness control: matches resolvedWorktreeId fallback and rejects shared worktrees.
    expect(workspaceMadeForWorker(db, targetDispatch.id, targetWt)).toBe(true)
    insertWorker.run('ctx_other', targetWt, '[]', '{}')
    expect(workspaceMadeForWorker(db, targetDispatch.id, targetWt)).toBe(false)
  })

  it('finds workspace holders by worktree index, reading terminal rows by owner', () => {
    const db = new OrchestrationDb(':memory:')
    dbs.push(db)
    const details = planDetails(db, WORKSPACE_HOLDERS_SQL, 'repo::/wt/target', 'repo::/wt/target')
    expect(details).toContain(
      'SEARCH worker_dispatches USING INDEX idx_worker_dispatches_worktree (<expr>=?)'
    )
    expect(
      details.some((line) =>
        line.endsWith('USING INDEX idx_remote_dispatch_attachments_worktree (worktree_id=?)')
      )
    ).toBe(true)
    // The union of both holder kinds is read back from memory; no table is scanned.
    expect(
      details.filter((line) => line.startsWith('SCAN ') && !line.startsWith('SCAN (subquery'))
    ).toEqual([])
  })
})
