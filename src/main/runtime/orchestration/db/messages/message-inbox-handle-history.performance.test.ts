import type { SQLInputValue } from 'node:sqlite'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { OrchestrationDb } from '../orchestration-db'

describe('getAllMessagesForHandle performance contract', () => {
  const dbs: OrchestrationDb[] = []
  afterEach(() => dbs.splice(0).forEach((db) => db.close()))

  it('executes handle+sequence indexed plans without temp B-tree sorts for global and run-scoped reads', () => {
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

    const capturePrepared = <T>(fn: () => T): { result: T; sql: string; args: SQLInputValue[] } => {
      let capturedSql = ''
      let capturedArgs: SQLInputValue[] = []
      const realPrepare = db.db.prepare.bind(db.db)
      const spy = vi.spyOn(db.db, 'prepare').mockImplementation((sql: string) => {
        capturedSql = sql
        const stmt = realPrepare(sql)
        const realAll = stmt.all.bind(stmt)
        vi.spyOn(stmt, 'all').mockImplementation((...args: SQLInputValue[]) => {
          capturedArgs = args
          return realAll(...args)
        })
        return stmt
      })
      try {
        const result = fn()
        return { result, sql: capturedSql, args: capturedArgs }
      } finally {
        spy.mockRestore()
      }
    }

    const globalCall = capturePrepared(() => db.getAllMessagesForHandle('coord-target', 2))
    expect(globalCall.result.map((m) => m.body)).toEqual(['msg-4', 'msg-3'])
    const globalPlan = db.db
      .prepare(`EXPLAIN QUERY PLAN ${globalCall.sql}`)
      .all(...globalCall.args)
      .map((row) => String(row.detail ?? ''))
    expect(globalPlan.some((line) => line.includes('idx_messages_to_handle_sequence'))).toBe(true)
    expect(globalPlan.some((line) => line.includes('USE TEMP B-TREE'))).toBe(false)

    const runCall = capturePrepared(() =>
      db.getAllMessagesForHandle('coord-target', 10, undefined, run1.id)
    )
    expect(runCall.result.map((m) => m.body)).toEqual(['msg-4', 'msg-2', 'msg-0'])
    const runPlan = db.db
      .prepare(`EXPLAIN QUERY PLAN ${runCall.sql}`)
      .all(...runCall.args)
      .map((row) => String(row.detail ?? ''))
    expect(runPlan.some((line) => line.includes('idx_messages_run_to_handle_sequence'))).toBe(true)
    expect(runPlan.some((line) => line.includes('USE TEMP B-TREE'))).toBe(false)

    const run1Questions = db.getAllMessagesForHandle('coord-target', 10, ['question'], run1.id)
    expect(run1Questions.map((m) => m.body)).toEqual(['msg-4'])
  })
})
