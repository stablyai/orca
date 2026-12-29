import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type Database from '../../../../sqlite/sync-database'
import { OrchestrationDb } from '../orchestration-db'
import '../contract-constants'
import '../messages/mailbox-routing-page'
import '../dispatch-row-writer'
import '../attempt-outcome-projection'
import { createRootDispatch, reattachDispatchConsumer } from '../root-dispatch-test-fixture'

type DatabaseHarness = {
  db: OrchestrationDb
  dir: string
  path: string
}

const harnesses: DatabaseHarness[] = []

afterEach(() => {
  const closed = harnesses.splice(0)
  for (const harness of closed) {
    harness.db.close()
  }
  for (const dir of new Set(closed.map((harness) => harness.dir))) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('Task/Dispatch invariant transactions', () => {
  it.each(['completed', 'failed'] as const)(
    'rolls back a %s Task when Dispatch settlement fails',
    (status) => {
      const { db } = createDatabase()
      const task = db.tasks.createTask({ runId: 'run_legacy_local', spec: 'atomic work' })
      const dependent = db.tasks.createTask({
        runId: 'run_legacy_local',
        spec: 'dependent work',
        deps: [task.id]
      })
      const dispatch = createRootDispatch(db, task.id, 'term_worker')
      reattachDispatchConsumer(db, {
        dispatchId: dispatch.id,
        paneKey: 'tab_worker:leaf_worker',
        processIncarnation: 'worker:1'
      })
      sqliteFor(db).exec(`
        CREATE TRIGGER reject_dispatch_settlement
        BEFORE UPDATE OF status ON dispatch_contexts
        WHEN OLD.id = '${dispatch.id}'
        BEGIN
          SELECT RAISE(ABORT, 'forced dispatch settlement failure');
        END;
      `)

      expect(() => db.taskStatus.updateTaskStatus(task.id, status, 'must roll back')).toThrow(
        'forced dispatch settlement failure'
      )
      expect(db.tasks.getTask(task.id)).toMatchObject({
        status: 'dispatched',
        result: null,
        completed_at: null
      })
      expect(db.dispatches.getDispatchContextById(dispatch.id)).toMatchObject({
        status: 'dispatched',
        completed_at: null,
        capability_revoked_at: null
      })
      expect(db.tasks.getTask(dependent.id)?.status).toBe('pending')
    }
  )

  it('does not commit a caller-owned transaction', () => {
    const { db } = createDatabase()
    const task = db.tasks.createTask({
      runId: 'run_legacy_local',
      spec: 'outer transaction work'
    })
    const dispatch = createRootDispatch(db, task.id, 'term_worker')
    const sqlite = sqliteFor(db)

    sqlite.exec('BEGIN IMMEDIATE')
    db.taskStatus.updateTaskStatus(task.id, 'failed', 'inside outer transaction')
    expect(db.tasks.getTask(task.id)?.status).toBe('failed')
    expect(db.dispatches.getDispatchContextById(dispatch.id)?.status).toBe('failed')
    sqlite.exec('ROLLBACK')

    expect(db.tasks.getTask(task.id)).toMatchObject({
      status: 'dispatched',
      result: null,
      completed_at: null
    })
    expect(db.dispatches.getDispatchContextById(dispatch.id)).toMatchObject({
      status: 'dispatched',
      completed_at: null,
      capability_revoked_at: null
    })
  })

  it.each(['pending', 'ready', 'blocked'] as const)(
    'rejects moving a Task to %s while a Dispatch remains active',
    (status) => {
      const { db } = createDatabase()
      const task = db.tasks.createTask({
        runId: 'run_legacy_local',
        spec: 'guarded work'
      })
      const dispatch = createRootDispatch(db, task.id, 'term_worker')

      expect(() =>
        db.taskStatus.updateTaskStatus(task.id, status, 'must not persist')
      ).toThrowError(
        expect.objectContaining({
          code: 'task_not_startable',
          data: { taskId: task.id, dispatchId: dispatch.id }
        })
      )
      expect(db.tasks.getTask(task.id)).toMatchObject({ status: 'dispatched', result: null })
      expect(db.dispatches.getDispatchContextById(dispatch.id)?.status).toBe('dispatched')
    }
  )

  it('settles for an ended attempt only while the Task still waits on it', () => {
    const { db } = createDatabase()
    const task = db.tasks.createTask({ runId: 'run_legacy_local', spec: 'retried work' })
    const settle = (dispatchId: string) =>
      db.taskStatus.updateTaskStatus(task.id, 'failed', 'late', dispatchId)
    const refused = expect.objectContaining({ code: 'task_not_startable' })

    const first = createRootDispatch(db, task.id, 'term_first')
    expect(() => settle(first.id)).toThrowError(refused)
    db.dispatchCompletion.failDispatch(first.id, 'lost', { workerProcessExited: true })
    const retry = createRootDispatch(db, task.id, 'term_retry')
    db.dispatchCompletion.failDispatch(retry.id, 'lost', { workerProcessExited: true })
    expect(() => settle(first.id)).toThrowError(refused)
    expect(db.tasks.getTask(task.id)?.status).toBe('ready')

    expect(settle(retry.id)).toMatchObject({ status: 'failed', result: 'late' })
    db.taskStatus.updateTaskStatus(task.id, 'completed', 'real work')
    expect(() => settle(retry.id)).toThrowError(refused)
    expect(db.tasks.getTask(task.id)).toMatchObject({ status: 'completed', result: 'real work' })
  })

  it('rejects moving a Task to dispatched without an active Dispatch', () => {
    const { db } = createDatabase()
    const task = db.tasks.createTask({
      runId: 'run_legacy_local',
      spec: 'unassigned work'
    })

    expect(() => db.taskStatus.updateTaskStatus(task.id, 'dispatched')).toThrowError(
      expect.objectContaining({
        code: 'task_not_startable',
        data: { taskId: task.id }
      })
    )
    expect(db.tasks.getTask(task.id)?.status).toBe('ready')
  })

  it('rejects worker authority when another Dispatch owns the pane', () => {
    const { db } = createDatabase()
    const ownerTask = db.tasks.createTask({
      runId: 'run_legacy_local',
      spec: 'current pane owner'
    })
    const owner = createRootDispatch(
      db,
      ownerTask.id,
      'term_owner',
      'tab_old:cccccccc-cccc-4ccc-8ccc-cccccccccccc'
    )
    const workerTask = db.tasks.createTask({
      runId: 'run_legacy_local',
      spec: 'competing supervised worker'
    })
    const started = db.workerStarts.createStartingWorkerDispatch({
      creator: { kind: 'system' },
      maxDepth: Number.MAX_SAFE_INTEGER,
      taskId: workerTask.id,
      startOptions: {}
    })

    expect(() =>
      db.workerAuthority.prepareStartingWorkerAuthority({
        dispatchId: started.dispatch.id,
        handle: 'term_reminted',
        paneKey: 'tab_new:cccccccc-cccc-4ccc-8ccc-cccccccccccc',
        processIncarnation: 'worker:1',
        worktreeId: 'repo::worker',
        effects: [],
        setupState: 'not_applicable',
        terminalOwnership: 'external'
      })
    ).toThrow(`already has an active dispatch (${owner.id} for task ${ownerTask.id})`)
    expect(db.dispatches.getDispatchContextById(started.dispatch.id)).toMatchObject({
      status: 'pending',
      assignee_handle: null,
      capability_hash: null
    })
    expect(db.workerDispatches.getWorkerDispatch(started.dispatch.id)).toMatchObject({
      state: 'starting',
      stage: 'accepted',
      agent_terminal_handle: null
    })
  })

  it('keeps a federated late start authoritative after rejecting Task failure', () => {
    const { db } = createDatabase()
    const task = db.tasks.createTask({
      runId: 'run_legacy_local',
      spec: 'federated lifecycle'
    })
    const started = db.workerStarts.createStartingWorkerDispatch({
      creator: { kind: 'system' },
      maxDepth: Number.MAX_SAFE_INTEGER,
      taskId: task.id,
      startOptions: {},
      federation: {
        environmentId: 'server-1',
        environmentName: 'worker server',
        peerFingerprint: 'peer-1',
        protocolVersion: 3
      }
    })

    expect(() =>
      db.taskStatus.updateTaskStatus(task.id, 'failed', 'must not outrun remote start')
    ).toThrowError(
      expect.objectContaining({
        code: 'task_not_startable',
        data: { taskId: task.id, dispatchId: started.dispatch.id }
      })
    )
    expect(() => db.workerDispatches.markWorkerDispatchReady(started.dispatch.id)).not.toThrow()
    expect(db.tasks.getTask(task.id)?.status).toBe('dispatched')
    expect(db.dispatches.getDispatchContextById(started.dispatch.id)?.status).toBe('dispatched')
    expect(db.workerDispatches.getWorkerDispatch(started.dispatch.id)?.state).toBe('ready')
  })

  it.each([
    [0, 'failed', 'ready', false],
    [2, 'circuit_broken', 'failed', true]
  ] as const)(
    'unblocks a start_unknown Task when failDispatch settles its live exit (prior failures: %d)',
    (priorFailures, expectedDispatchStatus, expectedTaskStatus, expectCompletedAt) => {
      const db = new OrchestrationDb(':memory:')
      try {
        const task = db.tasks.createTask({
          runId: 'run_legacy_local',
          spec: 'start_unknown live exit'
        })
        const { dispatch } = db.workerStarts.createStartingWorkerDispatch({
          creator: { kind: 'system' },
          maxDepth: 10,
          taskId: task.id,
          startOptions: { agent: 'codex' }
        })
        db.db
          .prepare('UPDATE dispatch_contexts SET failure_count = ? WHERE id = ?')
          .run(priorFailures, dispatch.id)
        db.workerDispatches.markWorkerStartUnknown(
          dispatch.id,
          'brief_unconfirmed',
          'The start outcome was not observed.'
        )
        expect(db.tasks.getTask(task.id)?.status).toBe('blocked')

        db.dispatchCompletion.failDispatch(dispatch.id, 'worker exited', {
          workerProcessExited: true
        })

        expect(db.workerDispatches.getWorkerDispatch(dispatch.id)?.state).toBe('failed')
        expect(db.dispatches.getDispatchContextById(dispatch.id)?.status).toBe(
          expectedDispatchStatus
        )
        expect(db.tasks.getTask(task.id)?.status).toBe(expectedTaskStatus)
        expect(db.tasks.getTask(task.id)?.completed_at !== null).toBe(expectCompletedAt)
      } finally {
        db.close()
      }
    }
  )
})

function createDatabase(path?: string): DatabaseHarness {
  const dir = path ? harnesses.find((harness) => harness.path === path)?.dir : undefined
  const ownedDir = dir ?? mkdtempSync(join(tmpdir(), 'orca-task-dispatch-db-'))
  const dbPath = path ?? join(ownedDir, 'orchestration.db')
  const harness = { db: new OrchestrationDb(dbPath), dir: ownedDir, path: dbPath }
  harnesses.push(harness)
  return harness
}

function sqliteFor(db: OrchestrationDb): Database.Database {
  return (db as unknown as { db: Database.Database }).db
}
