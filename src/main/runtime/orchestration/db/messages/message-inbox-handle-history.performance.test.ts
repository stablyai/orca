import { afterEach, describe, expect, it } from 'vitest'
import { OrchestrationDb } from '../orchestration-db'

describe('getAllMessagesForHandle performance contract', () => {
  const dbs: OrchestrationDb[] = []
  afterEach(() => dbs.splice(0).forEach((db) => db.close()))

  it('uses handle+sequence indexes without temp B-tree sorts for both global and run-scoped reads', () => {
    const db = new OrchestrationDb(':memory:')
    dbs.push(db)

    const run1 = db.createRun({
      objective: 'run-1',
      coordinatorHandle: 'coord-1',
      coordinatorPaneKey: null
    })
    const run2 = db.createRun({
      objective: 'run-2',
      coordinatorHandle: 'coord-2',
      coordinatorPaneKey: null
    })

    for (let i = 0; i < 5; i += 1) {
      db.insertMessage({
        runId: i % 2 === 0 ? run1.id : run2.id,
        from: 'worker-a',
        to: 'coord-target',
        subject: `subj-${i}`,
        type: i === 4 ? 'question' : 'status',
        body: `msg-${i}`
      })
    }

    const globalPlan = db.db
      .prepare(
        'EXPLAIN QUERY PLAN SELECT * FROM messages WHERE to_handle = ? ORDER BY sequence DESC LIMIT ?'
      )
      .all('coord-target', 10)
      .map((row) => String(row.detail ?? ''))

    expect(globalPlan.some((line) => line.includes('idx_messages_to_handle_sequence'))).toBe(true)
    expect(globalPlan.some((line) => line.includes('USE TEMP B-TREE'))).toBe(false)

    const runPlan = db.db
      .prepare(
        'EXPLAIN QUERY PLAN SELECT * FROM messages WHERE run_id = ? AND to_handle = ? ORDER BY sequence DESC LIMIT ?'
      )
      .all(run1.id, 'coord-target', 10)
      .map((row) => String(row.detail ?? ''))

    expect(runPlan.some((line) => line.includes('idx_messages_run_to_handle_sequence'))).toBe(true)
    expect(runPlan.some((line) => line.includes('USE TEMP B-TREE'))).toBe(false)

    const latestTwo = db.getAllMessagesForHandle('coord-target', 2)
    expect(latestTwo.map((m) => m.body)).toEqual(['msg-4', 'msg-3'])

    const run1Only = db.getAllMessagesForHandle('coord-target', 10, undefined, run1.id)
    expect(run1Only.map((m) => m.body)).toEqual(['msg-4', 'msg-2', 'msg-0'])

    const run1Questions = db.getAllMessagesForHandle('coord-target', 10, ['question'], run1.id)
    expect(run1Questions.map((m) => m.body)).toEqual(['msg-4'])
  })
})
