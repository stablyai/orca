import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import Database from '../../../../sqlite/sync-database'
import { OrchestrationDb } from '../orchestration-db'

describe('v60 Tasks of workers that ended', () => {
  const directories: string[] = []
  afterEach(() => {
    for (const directory of directories.splice(0)) {
      rmSync(directory, { recursive: true, force: true })
    }
  })

  function seed(stamp: number) {
    const directory = mkdtempSync(join(tmpdir(), 'orca-v60-'))
    directories.push(directory)
    const path = join(directory, 'orchestration.db')
    const db = new OrchestrationDb(path)
    const attempt = (task: string, worker: string, reason: string | null = null) => {
      const { dispatch } = db.workerStarts.createStartingWorkerDispatch({
        creator: { kind: 'system' },
        maxDepth: 10,
        taskId: task,
        startOptions: {}
      })
      const status = worker === 'ready' ? 'dispatched' : 'failed'
      db.db
        .prepare('UPDATE dispatch_contexts SET status = ?, termination_reason = ? WHERE id = ?')
        .run(status, reason, dispatch.id)
      db.db
        .prepare('UPDATE worker_dispatches SET state = ? WHERE dispatch_id = ?')
        .run(worker, dispatch.id)
    }
    const task = (name: string, status: string, ...attempts: [string, string?][]) => {
      const { id } = db.tasks.createTask({ runId: 'run_legacy_local', spec: name })
      for (const [worker, reason] of attempts) {
        db.db.prepare("UPDATE tasks SET status = 'ready' WHERE id = ?").run(id)
        attempt(id, worker, reason)
      }
      db.db.prepare('UPDATE tasks SET status = ? WHERE id = ?').run(status, id)
      return id
    }
    task('stopped', 'blocked', ['stopped'])
    task('abandoned', 'blocked', ['abandoned'])
    task('closed', 'ready', ['failed', 'operator_close'])
    task('crashed', 'ready', ['failed', 'exited'])
    task('stopped, then running', 'dispatched', ['stopped'], ['ready'])
    task('stopped, then crashed', 'ready', ['stopped'], ['failed', 'exited'])
    task('stop not proven', 'blocked', ['stop_unknown'])
    task('never started', 'ready')
    task('stopped, then freed by an answer', 'ready', ['stopped'])
    for (const state of ['stopped', 'ready']) {
      const id = task(`${state} on a paired computer`, 'blocked')
      const dispatch = `ctx_${state}`
      db.db
        .prepare(
          `INSERT INTO remote_placements (task_id, run_id, environment_id, conversation_id, state, request_key, prior_task_status, dispatch_id)
           VALUES (?, 'run_legacy_local', 'env', 'conversation', 'accepted', ?, 'ready', ?)`
        )
        .run(id, dispatch, dispatch)
      db.db
        .prepare(
          `INSERT INTO remote_dispatches (dispatch_id, conversation_id, run_id, environment_id, task_id, status, worker_state)
           VALUES (?, 'conversation', 'run_legacy_local', 'env', ?, 'failed', ?)`
        )
        .run(dispatch, id, state)
    }
    const waiting = task('waits for a decision', 'blocked', ['stopped'])
    db.decisionGates.createGate({ taskId: waiting, question: 'Which one?' })
    db.db.pragma(`user_version = ${stamp}`)
    db.close()
    return path
  }

  const statuses = (path: string) => {
    const db = new OrchestrationDb(path)
    try {
      return Object.fromEntries(
        db.db
          .prepare("SELECT spec, status || COALESCE(': ' || result, '') AS state FROM tasks")
          .all()
          .map((row) => [row.spec, row.state])
      )
    } finally {
      db.close()
    }
  }

  it.each([56, 58, 59])('ends only those, once, in a database stamped %i', (stamp) => {
    const path = seed(stamp)
    const ended = {
      stopped: 'failed: cancelled',
      abandoned: 'failed: cancelled',
      closed: 'failed: cancelled',
      crashed: 'ready',
      'stopped, then running': 'dispatched',
      'stopped, then crashed': 'ready',
      'stop not proven': 'blocked',
      'never started': 'ready',
      'stopped, then freed by an answer': 'ready',
      'stopped on a paired computer': 'failed: cancelled',
      'ready on a paired computer': 'blocked',
      'waits for a decision': 'blocked'
    }
    expect(statuses(path)).toEqual(ended)

    const raw = new Database(path)
    raw.exec("UPDATE tasks SET status = 'blocked', result = NULL WHERE spec = 'stopped'")
    raw.close()
    expect(statuses(path)).toEqual({ ...ended, stopped: 'blocked' })
  })
})
