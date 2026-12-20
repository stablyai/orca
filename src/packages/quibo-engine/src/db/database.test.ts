import { readdirSync } from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TEST_DSN_ENV } from '../contracts'
import { createDatabase } from '.'
import { createTemporaryDatabase, type TemporaryDatabase } from './__fixtures__/temporary-database'

const open = (dsn: string) => createDatabase({ config: { dsn } })
const LATEST = readdirSync(path.join(__dirname, '..', '..', 'migrations')).filter((file) =>
  file.endsWith('.sql')
).length

describe('database DSN', () => {
  it('refuses the factory database however it is written', () => {
    for (const dsn of [
      'postgres://localhost/factory',
      'postgresql://user:secret@127.0.0.1:5432/%66actory?sslmode=disable',
      'postgres:///Factory?host=/tmp'
    ]) {
      expect(() => open(dsn)).toThrow('never uses the "factory" database')
    }
    // Without a named database pg would fall back to the environment or user name.
    for (const dsn of ['', 'factory', 'postgres://factory@localhost', 'socket:/tmp?db=factory']) {
      expect(() => open(dsn)).toThrow('names a database')
    }
  })
})

describe.skipIf(!process.env[TEST_DSN_ENV])('database migrations', () => {
  let temp: TemporaryDatabase

  beforeEach(async () => {
    temp = await createTemporaryDatabase()
  })
  afterEach(async () => {
    await temp.drop()
  })

  it('migrates once, also when two engines start together', async () => {
    expect(await temp.db.schemaVersion()).toBe(0)
    await Promise.all([temp.db.migrate(), temp.connect().migrate()])
    await temp.db.migrate()
    expect(await temp.db.schemaVersion()).toBe(LATEST)
  })

  it('lets both sides of a deadlock commit, each exactly once', async () => {
    await temp.db.query('CREATE TABLE tallies (id int PRIMARY KEY, n int NOT NULL)')
    await temp.db.query('INSERT INTO tallies VALUES (1, 0), (2, 0)')
    let holding = 0
    let release = () => {}
    const bothHold = new Promise<void>((resolve) => (release = resolve))
    const bump = (db: typeof temp.db, order: number[]) =>
      db.transaction(async (tx) => {
        await tx.query('UPDATE tallies SET n = n + 1 WHERE id = $1', [order[0]])
        if (++holding === 2) {
          release()
        }
        await bothHold
        await tx.query('UPDATE tallies SET n = n + 1 WHERE id = $1', [order[1]])
      })

    await Promise.all([bump(temp.db, [1, 2]), bump(temp.connect(), [2, 1])])

    expect(await temp.db.query('SELECT n FROM tallies ORDER BY id')).toEqual([{ n: 2 }, { n: 2 }])
  })

  // An unhandled client error would fail the run: in the engine it ends the process.
  it('survives losing the connection in the middle of a transaction', async () => {
    const reported = vi.spyOn(console, 'error')
    const lost = temp.db.transaction(async (tx) => {
      const [{ pid }] = await tx.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')
      await temp.connect().query('SELECT pg_terminate_backend($1, 5000)', [pid])
      // The client hears of it only once the socket is read.
      await vi.waitFor(() => expect(reported).toHaveBeenCalled())
      await tx.query('SELECT 1')
    })
    await expect(lost).rejects.toThrow()
    reported.mockRestore()
    expect(await temp.db.query('SELECT 1 AS up')).toEqual([{ up: 1 }])
  })

  it('refuses a newer schema', async () => {
    await temp.db.migrate()
    await temp.db.query(`INSERT INTO schema_migrations (version, name) VALUES (99, 'future')`)
    await expect(temp.db.migrate()).rejects.toThrow('update Quibo')
  })

  it('numbers events without gaps and never lets them change', async () => {
    await temp.db.migrate()
    const insert = `INSERT INTO events (id, author, type) VALUES ($1, '{}', 'test') RETURNING sequence`
    await temp.db
      .transaction(async (tx) => {
        await tx.query(insert, ['rolled-back'])
        throw new Error('abort')
      })
      .catch(() => {})
    expect(await temp.db.query(insert, ['a'])).toEqual([{ sequence: 1 }])
    expect(await temp.db.query(insert, ['b'])).toEqual([{ sequence: 2 }])
    for (const sql of [`UPDATE events SET type = 'x'`, 'DELETE FROM events', 'TRUNCATE events']) {
      await expect(temp.db.query(sql)).rejects.toThrow('append only')
    }
  })
})
