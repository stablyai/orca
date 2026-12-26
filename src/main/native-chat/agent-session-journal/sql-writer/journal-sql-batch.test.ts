import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import Database from '../../../sqlite/sync-database'
import { JournalSqlBatch, JournalSqlBatchError } from './journal-sql-batch'

const databases: Database.Database[] = []
const directories: string[] = []
afterEach(() => {
  vi.restoreAllMocks()
  for (const db of databases.splice(0)) {
    db.close()
  }
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

function fixture() {
  const db = new Database(':memory:')
  databases.push(db)
  db.exec('CREATE TABLE writes (id INTEGER PRIMARY KEY, value TEXT NOT NULL)')
  return { db, batch: new JournalSqlBatch(db) }
}

it('rolls back a failed command while later commands see preceding successful writes', async () => {
  const { db, batch } = fixture()
  const failure = new Error('command failed')
  const answer = await batch.run([1, 2, 3], (id) => {
    const previous = db.prepare('SELECT id FROM writes ORDER BY id').all()
    db.prepare('INSERT INTO writes VALUES (?, ?)').run(id, 'written')
    if (id === 2) {
      throw failure
    }
    return previous
  })
  expect(answer).toEqual({
    outcomes: [
      { committed: true, value: [] },
      { committed: false, error: failure },
      { committed: true, value: [{ id: 1 }] }
    ]
  })
  expect(db.prepare('SELECT id, value FROM writes ORDER BY id').all()).toEqual([
    { id: 1, value: 'written' },
    { id: 3, value: 'written' }
  ])
  expect(db.isTransaction).toBe(false)
})

it('leaves newly admitted work for a new drain', async () => {
  const { db, batch } = fixture()
  const admitted = [1]
  const first = await batch.run(admitted, (id) => {
    db.prepare('INSERT INTO writes VALUES (?, ?)').run(id, 'stream')
    admitted.push(2)
    return id
  })
  expect(first.outcomes).toEqual([{ committed: true, value: 1 }])
  expect(db.prepare('SELECT id, value FROM writes').all()).toEqual([{ id: 1, value: 'stream' }])
  const send = await batch.run(admitted.slice(1), (id) => {
    db.prepare('INSERT INTO writes VALUES (?, ?)').run(id, 'send')
    return id
  })
  expect(send.outcomes).toEqual([{ committed: true, value: 2 }])
  expect(db.prepare('SELECT id, value FROM writes ORDER BY id').all()).toEqual([
    { id: 1, value: 'stream' },
    { id: 2, value: 'send' }
  ])
})

it.each([
  { ranFirst: null, failure: new Error('COMMIT answer lost') },
  { ranFirst: 'COMMIT', failure: new Error('COMMIT answer lost') },
  {
    ranFirst: 'ROLLBACK',
    failure: Object.assign(new Error('disk I/O error'), { code: 'ERR_SQLITE_ERROR', errcode: 10 })
  }
])(
  'treats a COMMIT failure as indeterminate after running $ranFirst: $failure.message',
  async ({ ranFirst, failure: commitFailure }) => {
    const committed = ranFirst === 'COMMIT'
    const { db, batch } = fixture()
    const exec = db.exec.bind(db)
    vi.spyOn(db, 'exec').mockImplementation((sql) => {
      if (sql === 'COMMIT') {
        if (ranFirst) {
          exec(ranFirst)
        }
        throw commitFailure
      }
      exec(sql)
    })
    let failure: unknown
    try {
      await batch.run([1], (id) => {
        db.prepare('INSERT INTO writes VALUES (?, ?)').run(id, 'written')
        return id
      })
    } catch (error) {
      failure = error
    }
    expect(failure).toBeInstanceOf(JournalSqlBatchError)
    expect(failure).toMatchObject({ outcome: 'indeterminate' })
    expect(db.prepare('SELECT id FROM writes').all()).toEqual(committed ? [{ id: 1 }] : [])
    await expect(batch.run([2], (id) => id)).rejects.toThrow(
      expect.objectContaining({ outcome: 'not-dispatched' })
    )
    expect(db.prepare('SELECT id FROM writes').all()).toEqual(committed ? [{ id: 1 }] : [])
  }
)

it('does not claim rollback when both command and outer rollback fail', async () => {
  const { db, batch } = fixture()
  const exec = db.exec.bind(db)
  const rollback = new Error('rollback failed')
  vi.spyOn(db, 'exec').mockImplementation((sql) => {
    if (sql.startsWith('ROLLBACK')) {
      throw rollback
    }
    exec(sql)
  })
  await expect(
    batch.run([1], (id) => {
      db.prepare('INSERT INTO writes VALUES (?, ?)').run(id, 'uncommitted')
      throw new Error('command failed')
    })
  ).rejects.toThrow(expect.objectContaining({ outcome: 'indeterminate', rollback }))
  expect(db.isTransaction).toBe(true)
  await expect(batch.run([2], (id) => id)).rejects.toThrow(
    expect.objectContaining({ outcome: 'not-dispatched' })
  )
  exec('ROLLBACK')
  expect(db.prepare('SELECT id FROM writes').all()).toEqual([])
})

it('admits later batches after SQLite rolls back a full database before COMMIT', async () => {
  const { db, batch } = fixture()
  db.pragma(`max_page_count=${Number(db.pragma('page_count', { simple: true }))}`)
  const exec = db.exec.bind(db)
  vi.spyOn(db, 'exec').mockImplementation((sql) => {
    if (sql === 'COMMIT') {
      // A real SQLITE_FULL, so SQLite itself rolls back as when COMMIT finds the disk full.
      db.prepare('INSERT INTO writes VALUES (0, ?)').run('x'.repeat(65536))
    }
    exec(sql)
  })
  await expect(
    batch.run([1], (id) => db.prepare('INSERT INTO writes VALUES (?, ?)').run(id, 'lost'))
  ).rejects.toThrow(
    expect.objectContaining({
      outcome: 'rolled-back',
      message: 'journal SQL batch failed: database or disk is full'
    })
  )
  vi.restoreAllMocks()
  await batch.run([2], (id) => db.prepare('INSERT INTO writes VALUES (?, ?)').run(id, 'written'))
  expect(db.prepare('SELECT id FROM writes').all()).toEqual([{ id: 2 }])
})

it('keeps a write refused by another connection until its lock clears or the wait is ended', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'journal-batch-lock-'))
  directories.push(directory)
  const filename = join(directory, 'journal.db')
  const holder = new Database(filename)
  const db = new Database(filename, { timeout: 0 })
  databases.push(holder, db)
  holder.exec('CREATE TABLE writes (id INTEGER PRIMARY KEY, value TEXT NOT NULL)')
  const batch = new JournalSqlBatch(db)
  const write = (id: number) =>
    batch.run(
      [id],
      () => {
        db.prepare('INSERT INTO writes VALUES (?, ?)').run(id, 'written')
        return id
      },
      'normal',
      true
    )
  holder.exec('BEGIN IMMEDIATE')
  const locked = write(1)
  holder.exec('ROLLBACK')
  expect((await locked).outcomes).toEqual([{ committed: true, value: 1 }])

  holder.exec('BEGIN IMMEDIATE')
  const abandoned = write(2)
  batch.endLockWaits()
  await expect(abandoned).rejects.toThrow(expect.objectContaining({ outcome: 'not-dispatched' }))
  holder.exec('ROLLBACK')
  await write(3)
  expect(db.prepare('SELECT id FROM writes ORDER BY id').all()).toEqual([{ id: 1 }, { id: 3 }])
})
