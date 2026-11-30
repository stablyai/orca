// #52427: idle-agent releases recheck a settled worker's open dispatches under the session lock; without the
// partial index that recheck walked every open dispatch on Electron main. Guards the seek at N and 10N.
import { afterEach, describe, expect, it } from 'vitest'
import { OrchestrationDb } from '../../db/orchestration-db'
import { OPEN_DISPATCH_FOR_WORKER_SQL } from './structured-worker-custody'

const dbs: OrchestrationDb[] = []
afterEach(() => dbs.splice(0).forEach((db) => db.close()))

function withOpenDispatches(count: number): OrchestrationDb {
  const db = new OrchestrationDb(':memory:')
  dbs.push(db)
  const run = db.createRun({
    objective: 'fleet',
    coordinatorHandle: 'coord',
    coordinatorPaneKey: null
  })
  const setIncarnation = db.db.prepare(
    `UPDATE dispatch_contexts SET process_incarnation = ? WHERE id = ?`
  )
  for (let i = 0; i < count; i += 1) {
    const task = db.createTask({ runId: run.id, spec: `task-${i}` })
    const dispatch = db.createDispatchContext({
      taskId: task.id,
      assigneeHandle: `worker-${i}`,
      creator: { kind: 'system' },
      maxDepth: 4
    })
    setIncarnation.run(`other-${i}`, dispatch.id)
  }
  return db
}

function plan(db: OrchestrationDb): string[] {
  return db.db
    .prepare(`EXPLAIN QUERY PLAN ${OPEN_DISPATCH_FOR_WORKER_SQL}`)
    .all('settled-worker')
    .map((row) => String(row.detail ?? ''))
}

describe('settled worker open-dispatch recheck', () => {
  it.each([100, 1_000])(
    'seeks the open-incarnation index with %i other open dispatches',
    (count) => {
      const db = withOpenDispatches(count)
      const details = plan(db)
      expect(details).toEqual([
        'SEARCH dispatch_contexts USING INDEX idx_dispatch_contexts_open_incarnation (process_incarnation=?)'
      ])
      expect(db.db.prepare(OPEN_DISPATCH_FOR_WORKER_SQL).get('settled-worker')).toBeUndefined()
      expect(db.db.prepare(OPEN_DISPATCH_FOR_WORKER_SQL).get('other-7')).toBeDefined()
    }
  )
})
