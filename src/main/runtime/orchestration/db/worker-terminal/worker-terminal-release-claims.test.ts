import { afterEach, describe, expect, it } from 'vitest'
import { OrchestrationDb } from '../orchestration-db'
import '../contract-constants'
import '../messages/mailbox-routing-page'
import '../dispatch-row-writer'
import '../attempt-outcome-projection'

const PANE_LEAF = '11111111-1111-4111-8111-111111111111'

describe('worker terminal automatic close', () => {
  const open: OrchestrationDb[] = []
  afterEach(() => {
    for (const db of open.splice(0)) {
      db.close()
    }
  })

  function startingWorker(db: OrchestrationDb, name: string): string {
    const run = db.runs.createRun({
      objective: name,
      coordinatorHandle: `term_${name}`,
      coordinatorPaneKey: `tab_${name}:${PANE_LEAF}`
    })
    const task = db.tasks.createTask({ spec: 'work', runId: run.id })
    const { dispatch } = db.workerStarts.createStartingWorkerDispatch({
      creator: { kind: 'system' },
      maxDepth: Number.MAX_SAFE_INTEGER,
      taskId: task.id,
      startOptions: {}
    })
    db.db
      .prepare(
        `INSERT INTO worker_terminal_resources
           (id, origin_dispatch_id, owner_dispatch_id, terminal_handle, ownership_state, release_state)
         VALUES (?, ?, ?, ?, 'owned', 'not_requested')`
      )
      .run(`resource_${name}`, dispatch.id, dispatch.id, `term_worker_${name}`)
    return dispatch.id
  }

  function keptWorker(
    db: OrchestrationDb,
    name: string,
    state: string,
    finishedAt: string,
    {
      reason = 'user_requested',
      hostScope = null
    }: { reason?: string; hostScope?: string | null } = {}
  ): void {
    const dispatchId = startingWorker(db, name)
    db.db
      .prepare('UPDATE worker_dispatches SET state = ?, updated_at = ? WHERE dispatch_id = ?')
      .run(state, finishedAt, dispatchId)
    db.db
      .prepare(
        `UPDATE worker_terminal_resources SET release_state = 'retained', retained_reason = ?,
           host_scope = ?, updated_at = '2025-01-01 00:00:00' WHERE owner_dispatch_id = ?`
      )
      .run(reason, hostScope, dispatchId)
  }

  function releaseStates(db: OrchestrationDb): Record<string, string> {
    const rows = db.db
      .prepare('SELECT id, release_state FROM worker_terminal_resources ORDER BY id')
      .all()
    return Object.fromEntries(rows.map((row) => [String(row.id), String(row.release_state)]))
  }

  it("closes each host's kept-open finished workers past the limit, oldest first", () => {
    const db = new OrchestrationDb(':memory:')
    open.push(db)
    keptWorker(db, 'working', 'succeeded', '2026-01-06 00:00:00')
    keptWorker(db, 'newest', 'stopped', '2026-01-05 02:00:00')
    keptWorker(db, 'iso', 'failed', '2026-01-05T01:00:00.000Z')
    keptWorker(db, 'oldest', 'succeeded', '2026-01-01 00:00:00')
    keptWorker(db, 'running', 'ready', '2025-12-01 00:00:00')
    keptWorker(db, 'pinned', 'succeeded', '2025-12-01 00:00:00', { reason: 'user_kept' })
    keptWorker(db, 'remote_a', 'succeeded', '2025-11-01 00:00:00', { hostScope: 'ssh:box' })
    keptWorker(db, 'remote_b', 'succeeded', '2025-11-01 00:00:00', { hostScope: 'ssh:box' })

    const claimed = db.terminalAutoRelease.claimWorkerTerminalsOverKeptLimit(
      (resource) => resource.terminal_handle === 'term_worker_working',
      2
    )

    expect(claimed).toBe(2)
    expect(releaseStates(db)).toEqual({
      resource_iso: 'requested',
      resource_newest: 'retained',
      resource_oldest: 'requested',
      resource_pinned: 'retained',
      resource_remote_a: 'retained',
      resource_remote_b: 'retained',
      resource_running: 'retained',
      resource_working: 'retained'
    })
  })

  it('closes a worker whose start failed, was stopped or whose stop found it gone', () => {
    const db = new OrchestrationDb(':memory:')
    open.push(db)
    const failed = startingWorker(db, 'failed_start')
    const stopping = ['stopped', 'gone', 'live'].map((name) => {
      const dispatchId = startingWorker(db, name)
      db.db
        .prepare("UPDATE worker_dispatches SET state = 'ready' WHERE dispatch_id = ?")
        .run(dispatchId)
      db.workerStops.beginWorkerStop(dispatchId, 'epoch_1')
      return dispatchId
    })

    db.workerDispatches.failWorkerStart(failed, 'agent_readiness', 'agent never became ready')
    db.workerStops.settleWorkerStop(stopping[0])
    db.workerStops.markWorkerStopUnknown(stopping[1], 'process missing', true)
    db.workerStops.markWorkerStopUnknown(stopping[2], 'identity changed', false)

    expect(
      db.terminalAutoRelease.claimDueWorkerTerminalAutoReleases(Date.parse('2100-01-01T00:00:00Z'))
    ).toBe(3)
    expect(releaseStates(db)).toEqual({
      resource_failed_start: 'requested',
      resource_gone: 'requested',
      resource_live: 'not_requested',
      resource_stopped: 'requested'
    })
  })
})
