import { afterEach, expect, it, vi } from 'vitest'
import { setActiveSink } from '../../../observability/tracer'
import { JournalSqlWriteVolumeDatabase } from '../database/journal-sql-write-volume-database'
import { JournalSqlBatch } from './journal-sql-batch'
import { JournalSqlWriteVolumeReport } from './journal-sql-write-volume-report'

afterEach(() => {
  setActiveSink(null)
  vi.useRealTimers()
})

it('attributes UTF-8 and blob bytes to the committed command after a failed savepoint', async () => {
  const database = new JournalSqlWriteVolumeDatabase(':memory:')
  try {
    database.exec('CREATE TABLE items (text TEXT UNIQUE, data BLOB)')
    const insert = database.prepare('INSERT INTO items VALUES (?, ?)')
    const batch = new JournalSqlBatch(database)
    const { outcomes } = await batch.run(['rolled back', 'é雪🍎'], (text) =>
      database.measureWrite(async () => {
        insert.run(text, new Uint8Array([1, 2]))
        if (text === 'rolled back') {
          insert.run(text, new Uint8Array())
        }
      })
    )
    expect(outcomes[0]?.committed).toBe(false)
    expect(outcomes[1]).toMatchObject({
      committed: true,
      value: { volume: { rows: 1, boundBytes: 11 } }
    })
    expect(database.prepare('SELECT text FROM items').all()).toEqual([{ text: 'é雪🍎' }])
  } finally {
    database.close()
  }
})

it('attributes row-returning writes through get, all, and an early-closed iterator', async () => {
  const database = new JournalSqlWriteVolumeDatabase(':memory:')
  try {
    database.exec('CREATE TABLE items (text TEXT)')
    const insert = database.prepare('INSERT INTO items VALUES (?), (?) RETURNING text')
    const { volume } = await database.measureWrite(async () => {
      insert.get('one', 'two')
      insert.all('three', 'four')
      for (const row of insert.iterate('five', 'six')) {
        expect(row.text).toBe('five')
        break
      }
      database.prepare('SELECT text FROM items WHERE text = ?').all('missing')
    })
    expect(volume).toEqual({ rows: 6, boundBytes: 22 })
  } finally {
    database.close()
  }
})

it('reports a nonempty window on its deadline without another acknowledgement and flushes on close', () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
  const spans: unknown[] = []
  setActiveSink({
    push: (record) => spans.push(record),
    flush: () => {},
    close: () => {}
  })
  const report = new JournalSqlWriteVolumeReport()
  report.record('steps', { rows: 1, boundBytes: 11 })
  vi.advanceTimersByTime(29_000)
  report.record('effects', { rows: 2, boundBytes: 22 })
  expect(spans).toEqual([])
  vi.advanceTimersByTime(1_000)
  expect(spans).toMatchObject([
    {
      name: 'agentSession.journal-writer-volume',
      attributes: {
        'journal_write.rows': 3,
        'journal_write.bound_bytes': 33,
        'journal_write.operations': {
          steps: { rows: 1, boundBytes: 11, writes: 1 },
          effects: { rows: 2, boundBytes: 22, writes: 1 }
        }
      }
    }
  ])
  report.record('effects', { rows: 1, boundBytes: 3 })
  report.flush()
  vi.advanceTimersByTime(60_000)
  expect(spans).toHaveLength(2)
})
