import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Database from '../../../../sqlite/sync-database'
import { OrchestrationDb } from '../../db/orchestration-db'
import '../../db/contract-constants'
import '../../db/messages/mailbox-routing-page'
import '../../db/dispatch-row-writer'
import '../../db/attempt-outcome-projection'
import { reconcileSettledWorkerDispatches } from '../../db/worker-dispatch/worker-dispatch-settlement'

const dispatchStates = ['pending', 'dispatched', 'completed', 'failed', 'circuit_broken'] as const
const workerStates = [
  'starting',
  'ready',
  'start_unknown',
  'stopping',
  'stop_unknown',
  'succeeded',
  'failed',
  'stopped',
  'abandoned'
] as const

describe('historical worker repair safety', () => {
  let directory: string
  let databasePath: string
  let db: OrchestrationDb
  let runId: string
  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'orca-worker-repair-safety-'))
    databasePath = join(directory, 'orchestration.db')
    db = new OrchestrationDb(databasePath)
    runId = db.runs.createRun({
      objective: 'repair safety',
      coordinatorHandle: null,
      coordinatorPaneKey: null
    }).id
  })
  afterEach(() => {
    db.close()
    rmSync(directory, { recursive: true, force: true })
  })

  function historicalWorker(dispatchState: (typeof dispatchStates)[number], state: string) {
    const task = db.tasks.createTask({ runId, spec: 'historical worker repair' })
    const { dispatch } = db.workerStarts.createStartingWorkerDispatch({
      creator: { kind: 'system' },
      maxDepth: Number.MAX_SAFE_INTEGER,
      taskId: task.id,
      startOptions: {}
    })
    db.workerAuthority.prepareStartingWorkerAuthority({
      dispatchId: dispatch.id,
      handle: `term_${dispatch.id}`,
      paneKey: `tab_${dispatch.id}:leaf`,
      processIncarnation: 'pty-live:22222222-2222-4222-8222-222222222222',
      worktreeId: 'folder-workspace',
      setupState: 'not_applicable',
      effects: [],
      terminalOwnership: 'created'
    })
    db.db
      .prepare('UPDATE dispatch_contexts SET status = ? WHERE id = ?')
      .run(dispatchState, dispatch.id)
    db.db
      .prepare('UPDATE worker_dispatches SET state = ?, last_error = ? WHERE dispatch_id = ?')
      .run(state, 'retain this diagnostic', dispatch.id)
    return {
      id: dispatch.id,
      task: db.tasks.getTask(task.id),
      dispatch: db.dispatches.getDispatchContextById(dispatch.id),
      worker: db.workerDispatches.getWorkerDispatch(dispatch.id),
      resource: db.workerTerminals.getWorkerTerminalResourceByOwner(dispatch.id),
      shouldSettle:
        ['completed', 'failed', 'circuit_broken'].includes(dispatchState) &&
        ['starting', 'ready', 'start_unknown', 'stopping', 'stop_unknown'].includes(state)
    }
  }

  it('repairs only settled assignments across all 45 state combinations and is idempotent', () => {
    const before = dispatchStates.flatMap((dispatchState) =>
      workerStates.map((state) => historicalWorker(dispatchState, state))
    )
    db.close()
    db = new OrchestrationDb(databasePath)
    for (const row of before) {
      expect(db.workerDispatches.getWorkerDispatch(row.id)).toEqual({
        ...row.worker,
        ...(row.shouldSettle
          ? { state: 'abandoned', stage: 'assignment_settled', updated_at: expect.any(String) }
          : {})
      })
      expect(db.dispatches.getDispatchContextById(row.id)).toEqual(row.dispatch)
      expect(db.tasks.getTask(row.task!.id)).toEqual(row.task)
      expect(db.workerTerminals.getWorkerTerminalResourceByOwner(row.id)).toEqual(row.resource)
    }
    db.db.exec(`CREATE TRIGGER reject_repeated_worker_repair BEFORE UPDATE ON worker_dispatches
      BEGIN SELECT RAISE(ABORT, 'worker changed on second open'); END;`)
    db.close()
    db = new OrchestrationDb(databasePath)
    const changesBefore = db.db.prepare('SELECT total_changes() AS changes').get()
    reconcileSettledWorkerDispatches(db.db)
    expect(db.db.prepare('SELECT total_changes() AS changes').get()).toEqual(changesBefore)
    expect(db.terminalRecovery.listLegacyWorkerTerminalRecoveryRows()).toHaveLength(10)
  })

  it('rolls back earlier repairs when a later historical worker cannot be settled', () => {
    const before = [historicalWorker('completed', 'ready'), historicalWorker('failed', 'ready')]
    db.db.exec(`
      CREATE TABLE repair_events (dispatch_id TEXT);
      CREATE TRIGGER count_worker_repair AFTER UPDATE ON worker_dispatches
        BEGIN INSERT INTO repair_events VALUES (NEW.dispatch_id); END;
      CREATE TRIGGER reject_second_repair BEFORE UPDATE ON worker_dispatches
        WHEN (SELECT COUNT(*) FROM repair_events) = 1
        BEGIN SELECT RAISE(ABORT, 'second historical repair failed'); END;
    `)
    expect(() => reconcileSettledWorkerDispatches(db.db)).toThrow('second historical repair failed')
    expect(db.db.prepare('SELECT dispatch_id FROM repair_events').all()).toEqual([])
    for (const row of before) {
      expect(db.workerDispatches.getWorkerDispatch(row.id)).toEqual(row.worker)
      expect(db.dispatches.getDispatchContextById(row.id)).toEqual(row.dispatch)
      expect(db.workerTerminals.getWorkerTerminalResourceByOwner(row.id)).toEqual(row.resource)
    }
    expect(db.db.isTransaction).toBe(false)
  })

  it('does not take a writer lock for a healthy database while another writer is active', () => {
    historicalWorker('completed', 'succeeded')
    const writer = new Database(databasePath)
    db.db.pragma('busy_timeout = 0')
    writer.exec('BEGIN IMMEDIATE')
    const exec = vi.spyOn(db.db, 'exec')
    try {
      expect(() => reconcileSettledWorkerDispatches(db.db)).not.toThrow()
      expect(exec).not.toHaveBeenCalled()
    } finally {
      exec.mockRestore()
      writer.exec('ROLLBACK')
      writer.close()
    }
  })

  it('repairs stale bookkeeping reintroduced by an older writer after an earlier repair', () => {
    const worker = historicalWorker('completed', 'ready')
    reconcileSettledWorkerDispatches(db.db)
    expect(db.workerDispatches.getWorkerDispatch(worker.id)?.state).toBe('abandoned')

    const olderWriter = new Database(databasePath)
    try {
      olderWriter
        .prepare("UPDATE worker_dispatches SET state = 'ready' WHERE dispatch_id = ?")
        .run(worker.id)
    } finally {
      olderWriter.close()
    }
    db.close()
    db = new OrchestrationDb(databasePath)
    expect(db.workerDispatches.getWorkerDispatch(worker.id)?.state).toBe('abandoned')
    expect(db.workerTerminals.getWorkerTerminalResourceByOwner(worker.id)).toEqual(worker.resource)
  })
})
