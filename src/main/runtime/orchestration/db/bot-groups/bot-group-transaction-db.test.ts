import { expect, it, onTestFinished } from 'vitest'
import { OrchestrationDb } from '../orchestration-db'
import { runBotGroupTransaction } from './bot-group-transaction-db'

it('preserves the SQLite error when a full database has already rolled back the savepoint', () => {
  const connection = new OrchestrationDb(':memory:')
  onTestFinished(() => connection.close())
  const { db } = connection
  db.exec('CREATE TABLE report_pages (payload BLOB NOT NULL)')
  const pageCount = Number(db.pragma('page_count', { simple: true }))
  db.pragma(`max_page_count = ${pageCount}`)

  expect(() =>
    runBotGroupTransaction.call(connection, () => {
      db.exec("INSERT INTO report_pages VALUES (X'01')")
      db.exec('INSERT INTO report_pages VALUES (zeroblob(100000))')
    })
  ).toThrow(expect.objectContaining({ errcode: 13 }))
  expect(db.prepare('SELECT payload FROM report_pages').all()).toEqual([])
})
