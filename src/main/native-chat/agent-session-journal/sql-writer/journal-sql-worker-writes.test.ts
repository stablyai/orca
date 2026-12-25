import { afterEach, expect, it } from 'vitest'
import Database from '../../../sqlite/sync-database'
import { JournalForkStages } from '../forks/journal-fork-stages'
import { JournalSqlBatch } from './journal-sql-batch'
import { JournalSqlCommand } from '../writing/journal-sql-command'
import type { JournalSqlWriteContext, JournalSqlWriteRequest } from './journal-sql-write-request'
import { runJournalSqlWorkerWrites } from './journal-sql-worker-writes'

const databases: Database.Database[] = []

afterEach(() => {
  for (const db of databases.splice(0)) {
    db.close()
  }
})

function fixture() {
  const database = new Database(':memory:')
  databases.push(database)
  const forks = new JournalForkStages(database, '/tmp')
  const executor = new JournalSqlCommand(database, '/tmp', forks)
  const writer = new JournalSqlBatch(database)
  const context: JournalSqlWriteContext = {
    database,
    executor,
    forks,
    stateDirectory: '/tmp',
    legacyCustody: undefined,
    destinationCurrent: () => true
  }
  return { context, writer, forks }
}

it('commits a write batch and acknowledges fork stage state on an in-memory database', async () => {
  const { context, writer, forks } = fixture()
  const requests: JournalSqlWriteRequest[] = [
    { id: 1, command: { type: 'effects', effects: [] } },
    {
      id: 2,
      command: {
        type: 'maintenance',
        operation: { kind: 'fork-source-hold', sessionId: 'session-1' }
      }
    }
  ]

  const result = await runJournalSqlWorkerWrites(context, writer, requests, {
    urgent: false,
    readOnly: false,
    fault: undefined
  })

  expect(result.rolledBack).toBe(false)
  expect(result.fault).toBeUndefined()
  expect(result.responses).toHaveLength(2)
  expect(result.responses[0]).toEqual({ type: 'effects', id: 1, results: [] })
  expect(result.responses[1]).toMatchObject({ type: 'maintenance', id: 2 })
  forks.rollback()
  expect(forks.holdsAttachments('session-1')).toBe(true)
})

it('rejects batches on read-only databases and propagates existing fatal faults', async () => {
  const { context, writer } = fixture()
  const requests: JournalSqlWriteRequest[] = [{ id: 10, command: { type: 'effects', effects: [] } }]

  const readOnlyResult = await runJournalSqlWorkerWrites(context, writer, requests, {
    urgent: true,
    readOnly: true,
    fault: undefined
  })
  expect(readOnlyResult.rolledBack).toBe(false)
  expect(readOnlyResult.fault).toBeUndefined()
  expect(readOnlyResult.responses).toEqual([
    expect.objectContaining({
      type: 'failed',
      id: 10,
      outcome: 'not-dispatched',
      fatal: false
    })
  ])

  const existingFault = new Error('disk full')
  const faultResult = await runJournalSqlWorkerWrites(context, writer, requests, {
    urgent: false,
    readOnly: false,
    fault: existingFault
  })
  expect(faultResult.fault).toBe(existingFault)
  expect(faultResult.responses).toEqual([
    expect.objectContaining({
      type: 'failed',
      id: 10,
      outcome: 'not-dispatched',
      fatal: true
    })
  ])
})
