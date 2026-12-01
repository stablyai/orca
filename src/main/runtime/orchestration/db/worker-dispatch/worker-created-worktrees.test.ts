import { afterEach, describe, expect, it } from 'vitest'
import { OrchestrationDb } from '../orchestration-db'
import { listWorkerCreatedWorktrees } from './worker-created-worktrees'

const FAILED_AT = '2026-11-30T10:00:00.000Z'

function failedWorkerWithoutTerminal(
  db: OrchestrationDb,
  worktreeId: string,
  state = 'failed'
): string {
  const run = db.createRun({
    objective: 'failed-start',
    coordinatorHandle: 'coord',
    coordinatorPaneKey: null
  })
  const task = db.createTask({ runId: run.id, spec: 'failed start' })
  const dispatch = db.createDispatchContext({
    taskId: task.id,
    assigneeHandle: `worker-${state}`,
    creator: { kind: 'system' },
    maxDepth: 4
  })
  db.db
    .prepare(
      `INSERT INTO worker_dispatches (dispatch_id, state, worktree_id, effects, start_options, updated_at)
       VALUES (?, ?, ?, ?, '{}', ?)`
    )
    .run(
      dispatch.id,
      state,
      worktreeId,
      JSON.stringify([{ kind: 'worktree', id: worktreeId, action: 'created_child' }]),
      FAILED_AT
    )
  return dispatch.id
}

describe('a worker that failed before its terminal existed', () => {
  const dbs: OrchestrationDb[] = []
  afterEach(() => dbs.splice(0).forEach((db) => db.close()))

  function openDb(): OrchestrationDb {
    const db = new OrchestrationDb(':memory:')
    dbs.push(db)
    return db
  }

  it('releases as already released instead of no_owned_resource', () => {
    const db = openDb()
    const dispatchId = failedWorkerWithoutTerminal(db, 'repo::/wt/failed')

    expect(db.requestWorkerTerminalRelease(dispatchId)).toEqual({
      disposition: 'already_released',
      resource: null
    })
  })

  it('leaves its created workspace visible to workspace cleanup as released', () => {
    const db = openDb()
    failedWorkerWithoutTerminal(db, 'repo::/wt/failed')

    expect(listWorkerCreatedWorktrees(db).get('repo::/wt/failed')).toEqual({
      workerStartedAt: Date.parse(FAILED_AT),
      released: true
    })
  })

  it('keeps a stopped worker without a terminal unreleased, as before', () => {
    const db = openDb()
    const dispatchId = failedWorkerWithoutTerminal(db, 'repo::/wt/stopped', 'stopped')

    expect(db.requestWorkerTerminalRelease(dispatchId)).toMatchObject({
      disposition: 'retained',
      reason: 'no_owned_resource'
    })
    expect(listWorkerCreatedWorktrees(db).has('repo::/wt/stopped')).toBe(false)
  })

  it('does not release a workspace another worker still uses', () => {
    const db = openDb()
    failedWorkerWithoutTerminal(db, 'repo::/wt/shared')
    failedWorkerWithoutTerminal(db, 'repo::/wt/shared', 'ready')

    expect(listWorkerCreatedWorktrees(db).get('repo::/wt/shared')?.released).toBe(false)
  })
})
