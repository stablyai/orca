import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type Database from '../../../../sqlite/sync-database'
import { OrchestrationDb } from '../orchestration-db'
import '../contract-constants'
import '../messages/mailbox-routing-page'
import '../dispatch-row-writer'
import '../attempt-outcome-projection'
import { createRootDispatch } from '../root-dispatch-test-fixture'

type DatabaseHarness = {
  db: OrchestrationDb
  dir: string
  path: string
}

const harnesses: DatabaseHarness[] = []

afterEach(() => {
  vi.restoreAllMocks()
  const closed = harnesses.splice(0)
  for (const harness of closed) {
    harness.db.close()
  }
  for (const dir of new Set(closed.map((harness) => harness.dir))) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('Task/Dispatch concurrency', () => {
  it('reads a concurrent Task result before applying an explicit status correction', () => {
    const first = createDatabase()
    const concurrent = createDatabase(first.path)
    const task = first.db.tasks.createTask({
      runId: 'run_legacy_local',
      spec: 'concurrent status winner'
    })
    const sqlite = sqliteFor(first.db)
    const exec = sqlite.exec.bind(sqlite)
    let concurrentWon = false
    vi.spyOn(sqlite, 'exec').mockImplementation((sql) => {
      if (!concurrentWon && sql === 'BEGIN IMMEDIATE') {
        concurrentWon = true
        expect(
          concurrent.db.taskStatus.updateTaskStatus(task.id, 'failed', 'concurrent winner')
        ).toMatchObject({ status: 'failed' })
      }
      return exec(sql)
    })

    expect(first.db.taskStatus.updateTaskStatus(task.id, 'completed')).toMatchObject({
      status: 'completed',
      result: 'concurrent winner'
    })
    expect(concurrentWon).toBe(true)
    expect(first.db.tasks.getTask(task.id)).toMatchObject({
      status: 'completed',
      result: 'concurrent winner'
    })
  })

  it('holds the Task status writer reservation through its lifecycle reads', () => {
    const first = createDatabase()
    const concurrent = createDatabase(first.path)
    const task = first.db.tasks.createTask({
      runId: 'run_legacy_local',
      spec: 'reserved status winner'
    })
    const sqlite = sqliteFor(first.db)
    const exec = sqlite.exec.bind(sqlite)
    sqliteFor(concurrent.db).pragma('busy_timeout = 0')
    let concurrentBlocked = false
    vi.spyOn(sqlite, 'exec').mockImplementation((sql) => {
      const result = exec(sql)
      if (!concurrentBlocked && sql === 'BEGIN IMMEDIATE') {
        concurrentBlocked = true
        expect(() =>
          concurrent.db.taskStatus.updateTaskStatus(task.id, 'failed', 'concurrent loser')
        ).toThrow(/database is locked/)
      }
      return result
    })

    expect(
      first.db.taskStatus.updateTaskStatus(task.id, 'completed', 'reserved winner')
    ).toMatchObject({
      status: 'completed',
      result: 'reserved winner'
    })
    expect(concurrentBlocked).toBe(true)
    expect(concurrent.db.tasks.getTask(task.id)).toMatchObject({
      status: 'completed',
      result: 'reserved winner'
    })
  })

  it('rolls back Dispatch failure when Task requeue fails', () => {
    const { db } = createDatabase()
    const task = db.tasks.createTask({ runId: 'run_legacy_local', spec: 'atomic retry failure' })
    const dispatch = createRootDispatch(db, task.id, 'term_worker')
    sqliteFor(db).exec(`
      CREATE TRIGGER reject_task_requeue
      BEFORE UPDATE OF status ON tasks
      WHEN OLD.id = '${task.id}'
      BEGIN
        SELECT RAISE(ABORT, 'forced task requeue failure');
      END;
    `)

    expect(() => db.dispatchCompletion.failDispatch(dispatch.id, 'must roll back')).toThrow(
      'forced task requeue failure'
    )
    expect(db.tasks.getTask(task.id)?.status).toBe('dispatched')
    expect(db.dispatches.getDispatchContextById(dispatch.id)).toMatchObject({
      status: 'dispatched',
      failure_count: 0,
      last_failure: null,
      completed_at: null,
      capability_revoked_at: null
    })
  })

  it('does not let stale failure overwrite a completed worker report', () => {
    const first = createDatabase()
    const concurrent = createDatabase(first.path)
    const task = first.db.tasks.createTask({
      runId: 'run_legacy_local',
      spec: 'worker completion wins'
    })
    const started = first.db.workerStarts.createStartingWorkerDispatch({
      creator: { kind: 'system' },
      maxDepth: Number.MAX_SAFE_INTEGER,
      taskId: task.id,
      startOptions: {}
    })
    first.db.workerAuthority.prepareStartingWorkerAuthority({
      dispatchId: started.dispatch.id,
      handle: 'term_worker',
      paneKey: 'tab_worker:aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      processIncarnation: 'worker:1',
      worktreeId: 'repo::worker',
      effects: [],
      setupState: 'not_applicable',
      terminalOwnership: 'created'
    })
    first.db.workerDispatches.markWorkerDispatchReady(started.dispatch.id)
    const sqlite = sqliteFor(first.db)
    const exec = sqlite.exec.bind(sqlite)
    let completionWon = false
    vi.spyOn(sqlite, 'exec').mockImplementation((sql) => {
      if (!completionWon && sql === 'BEGIN IMMEDIATE') {
        completionWon = true
        expect(
          concurrent.db.workerReports.settleWorkerReport({
            taskId: task.id,
            dispatchId: started.dispatch.id,
            outcome: 'succeeded',
            result: 'completed concurrently'
          })
        ).toMatchObject({ action: 'settled', duplicate: false })
      }
      return exec(sql)
    })

    expect(
      first.db.dispatchCompletion.failDispatch(started.dispatch.id, 'stale failure', {
        workerProcessExited: true
      })
    ).toMatchObject({
      status: 'completed',
      failure_count: 0
    })
    expect(completionWon).toBe(true)
    expect(first.db.tasks.getTask(task.id)).toMatchObject({
      status: 'completed',
      result: 'completed concurrently'
    })
    expect(first.db.workerDispatches.getWorkerDispatch(started.dispatch.id)?.state).toBe(
      'succeeded'
    )
    expect(first.db.dispatches.getDispatchContextById(started.dispatch.id)).toMatchObject({
      status: 'completed',
      last_failure: null
    })
  })

  it('keeps nested dispatch failure atomic with its caller transaction', () => {
    const { db } = createDatabase()
    const task = db.tasks.createTask({
      runId: 'run_legacy_local',
      spec: 'nested atomic failure'
    })
    const dispatch = createRootDispatch(db, task.id, 'term_worker')
    const sqlite = sqliteFor(db)

    sqlite.exec('BEGIN IMMEDIATE')
    expect(db.dispatchCompletion.failDispatch(dispatch.id, 'nested failure')).toMatchObject({
      status: 'failed'
    })
    expect(sqlite.isTransaction).toBe(true)
    expect(db.dispatches.getDispatchContextById(dispatch.id)?.status).toBe('failed')
    sqlite.exec('ROLLBACK')

    expect(db.tasks.getTask(task.id)?.status).toBe('dispatched')
    expect(db.dispatches.getDispatchContextById(dispatch.id)).toMatchObject({
      status: 'dispatched',
      failure_count: 0,
      last_failure: null
    })
  })

  it('serializes reminted-pane worker authority claims', () => {
    const first = createDatabase()
    const concurrent = createDatabase(first.path)
    const losingTask = first.db.tasks.createTask({
      runId: 'run_legacy_local',
      spec: 'losing worker'
    })
    const winningTask = first.db.tasks.createTask({
      runId: 'run_legacy_local',
      spec: 'winning worker'
    })
    const loser = first.db.workerStarts.createStartingWorkerDispatch({
      creator: { kind: 'system' },
      maxDepth: Number.MAX_SAFE_INTEGER,
      taskId: losingTask.id,
      startOptions: {}
    })
    const winner = concurrent.db.workerStarts.createStartingWorkerDispatch({
      creator: { kind: 'system' },
      maxDepth: Number.MAX_SAFE_INTEGER,
      taskId: winningTask.id,
      startOptions: {}
    })
    const sqlite = sqliteFor(first.db)
    const exec = sqlite.exec.bind(sqlite)
    let winnerClaimed = false
    vi.spyOn(sqlite, 'exec').mockImplementation((sql) => {
      if (!winnerClaimed && sql === 'BEGIN IMMEDIATE') {
        winnerClaimed = true
        concurrent.db.workerAuthority.prepareStartingWorkerAuthority({
          dispatchId: winner.dispatch.id,
          handle: 'term_reminted',
          paneKey: 'tab_new:bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
          processIncarnation: 'winner:1',
          worktreeId: 'repo::winner',
          effects: [],
          setupState: 'not_applicable',
          terminalOwnership: 'created'
        })
      }
      return exec(sql)
    })

    expect(() =>
      first.db.workerAuthority.prepareStartingWorkerAuthority({
        dispatchId: loser.dispatch.id,
        handle: 'term_original',
        paneKey: 'tab_old:bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
        processIncarnation: 'loser:1',
        worktreeId: 'repo::loser',
        effects: [],
        setupState: 'not_applicable',
        terminalOwnership: 'created'
      })
    ).toThrow(`already has an active dispatch (${winner.dispatch.id} for task ${winningTask.id})`)
    expect(first.db.dispatches.getDispatchContextById(loser.dispatch.id)).toMatchObject({
      assignee_handle: null,
      process_incarnation: null
    })
    expect(first.db.workerDispatches.getWorkerDispatch(loser.dispatch.id)).toMatchObject({
      stage: 'accepted',
      agent_terminal_handle: null
    })
    expect(
      first.db.workerTerminals.getWorkerTerminalResourceByOwner(loser.dispatch.id)
    ).toBeUndefined()
    expect(first.db.dispatches.getDispatchContextById(winner.dispatch.id)).toMatchObject({
      assignee_handle: 'term_reminted',
      process_incarnation: 'winner:1'
    })
    expect(
      first.db.workerTerminals.getWorkerTerminalResourceByOwner(winner.dispatch.id)
    ).toMatchObject({
      terminal_handle: 'term_reminted',
      ownership_state: 'owned'
    })
    expect(
      sqlite
        .prepare(
          `SELECT COUNT(*) AS count FROM dispatch_contexts
           WHERE status IN ('pending', 'dispatched') AND process_incarnation IS NOT NULL`
        )
        .get()
    ).toEqual({ count: 1 })
  })
})

function createDatabase(path?: string): DatabaseHarness {
  const dir = path ? harnesses.find((harness) => harness.path === path)?.dir : undefined
  const ownedDir = dir ?? mkdtempSync(join(tmpdir(), 'orca-task-dispatch-races-'))
  const dbPath = path ?? join(ownedDir, 'orchestration.db')
  const harness = { db: new OrchestrationDb(dbPath), dir: ownedDir, path: dbPath }
  harnesses.push(harness)
  return harness
}

function sqliteFor(db: OrchestrationDb): Database.Database {
  return (db as unknown as { db: Database.Database }).db
}
