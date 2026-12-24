import { tmpdir } from 'node:os'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { type CloudDatabase, openCloudDatabase } from './cloud-database.js'
import {
  PREPARED_STATEMENTS_MAX,
  PREPARED_TEXT_MAX_CHARS,
  PREPARED_TOTAL_MAX_CHARS,
  PreparedStatements
} from './prepared-statements.js'

const postgresUrl = process.env.ORCA_CLOUD_DATABASE_TEST_URL

const nameAfterManyUses = (text: string, params: unknown[] = [1]) => {
  const statements = new PreparedStatements()
  let name: string | undefined
  for (let use = 0; use < 30; use++) {
    name = statements.nameFor(text, params)
  }
  return name
}

describe('which statements are prepared', () => {
  it.each([
    'SELECT * FROM fruit WHERE id = $1',
    'SELECT f.* FROM fruit f WHERE id = $1',
    'SELECT 1 AS one, * FROM fruit WHERE id = $1',
    'SELECT DISTINCT ON (kind) * FROM fruit WHERE id = $1',
    'INSERT INTO fruit (id) VALUES ($1) RETURNING *',
    'WITH f AS (SELECT\n  * FROM fruit) SELECT id FROM f WHERE id = $1',
    'ALTER TABLE fruit ADD COLUMN x TEXT'
  ])('never %s', (text) => {
    expect(nameAfterManyUses(text)).toBeUndefined()
  })

  it.each([
    'SELECT count(*) AS n FROM fruit WHERE id = $1',
    'UPDATE fruit SET size = size * 2 WHERE id = $1'
  ])('but does %s', (text) => {
    expect(nameAfterManyUses(text)).toMatch(/^orca_[0-9a-f]{40}$/)
  })

  it('never one its service plans with values', () => {
    const statements = new PreparedStatements((text) => text.includes('LIKE'))
    const names = (text: string) =>
      Array.from({ length: 30 }, () => statements.nameFor(text, ['a%'])).at(-1)
    expect(names('SELECT id FROM fruit WHERE note LIKE $1')).toBeUndefined()
    expect(names('SELECT id FROM fruit WHERE note = $1')).toMatch(/^orca_/)
  })

  it('never more than the limit, and not a text seen once', () => {
    const statements = new PreparedStatements()
    const names = new Set<string | undefined>()
    for (let i = 0; i < PREPARED_STATEMENTS_MAX + 50; i++) {
      expect(statements.nameFor(`SELECT ${i} WHERE 1 = $1`, [1])).toBeUndefined()
      for (let use = 0; use < 20; use++) {
        names.add(statements.nameFor(`SELECT ${i} WHERE 1 = $1`, [1]))
      }
    }
    names.delete(undefined)
    expect(names.size).toBe(PREPARED_STATEMENTS_MAX)
  })

  it('never a long text, nor more characters than the limit in all', () => {
    const statements = new PreparedStatements()
    const ofLength = (id: number, length: number) =>
      `SELECT ${id} WHERE 1 = $1 --`.padEnd(length, 'x')
    const names = new Set<string | undefined>()
    for (let id = 0; id < 40; id++) {
      for (let use = 0; use < 30; use++) {
        expect(
          statements.nameFor(ofLength(id, PREPARED_TEXT_MAX_CHARS + 1), [1])
        ).toBeUndefined()
        names.add(statements.nameFor(ofLength(id, PREPARED_TEXT_MAX_CHARS), [1]))
      }
    }
    names.delete(undefined)
    expect(names.size).toBe(Math.floor(PREPARED_TOTAL_MAX_CHARS / PREPARED_TEXT_MAX_CHARS))
    expect(statements.report()).toMatchObject({
      remembered: names.size,
      characters: names.size * PREPARED_TEXT_MAX_CHARS,
      forgotten: 0
    })
    expect(statements.report()).toMatchObject({ preparedRuns: 0, otherRuns: 0, reruns: 0 })
  })
})

// A table changed by a newer copy while this one keeps running, its statements already prepared.
describe.runIf(postgresUrl)('a table change under prepared statements', () => {
  const opened: CloudDatabase[] = []
  const open = async (prepareStatements: boolean, poolMax = 1) => {
    const database = await openCloudDatabase({
      service: 'prepared-test',
      schemaStatements: [],
      databaseUrl: postgresUrl!,
      dataDir: tmpdir(),
      poolMax,
      prepareStatements
    })
    opened.push(database)
    return database
  }
  const times = async (count: number, run: () => Promise<unknown>) => {
    for (let i = 0; i < count; i++) {
      await run()
    }
  }
  const prepared = async (database: CloudDatabase) =>
    (await database.query('SELECT statement FROM pg_prepared_statements')).map((row) =>
      String(row.statement)
    )
  let newer: CloudDatabase

  beforeEach(async () => {
    newer = await open(false)
    await newer.query('DROP TABLE IF EXISTS prepared_fruit')
    await newer.query('CREATE TABLE prepared_fruit (id INTEGER PRIMARY KEY, size INTEGER, note TEXT)')
    await newer.query("INSERT INTO prepared_fruit VALUES (1, 10, 'ripe')")
  })

  afterEach(async () => {
    await newer.query('DROP TABLE IF EXISTS prepared_fruit')
    await Promise.all(opened.splice(0).map((database) => database.close()))
    vi.restoreAllMocks()
  })

  it('prepares only when asked to', async () => {
    const read = 'SELECT size FROM prepared_fruit WHERE id = ?'
    const [on, off] = [await open(true), await open(false)]
    await times(30, () => on.query(read, [1]))
    await times(30, () => off.query(read, [1]))
    expect(await prepared(on)).toEqual(['SELECT size FROM prepared_fruit WHERE id = $1'])
    expect(await prepared(off)).toEqual([])
  })

  it('keeps reading and writing after columns and indexes are added and removed', async () => {
    const older = await open(true)
    const everything = async () => [
      await older.query('SELECT * FROM prepared_fruit WHERE id = ?', [1]),
      await older.query('SELECT size FROM prepared_fruit WHERE id = ?', [1]),
      await older.query('UPDATE prepared_fruit SET size = size + ? WHERE id = ? RETURNING size', [
        0, 1
      ]),
      await older.transaction((tx) =>
        tx.query('INSERT INTO prepared_fruit (id, size) VALUES (?, ?) ON CONFLICT DO NOTHING', [
          1, 5
        ])
      )
    ]
    await times(30, everything)
    expect(await prepared(older)).toHaveLength(3)
    for (const change of [
      'ALTER TABLE prepared_fruit ADD COLUMN color TEXT',
      "ALTER TABLE prepared_fruit ADD COLUMN kind TEXT NOT NULL DEFAULT 'apple'",
      'CREATE INDEX prepared_fruit_size ON prepared_fruit (size)',
      'DROP INDEX prepared_fruit_size',
      'ALTER TABLE prepared_fruit DROP COLUMN note'
    ]) {
      await newer.query(change)
      const [all, size, updated, inserted] = await everything()
      expect(all).toMatchObject([{ id: 1, size: 10 }])
      expect(size).toEqual([{ size: 10 }])
      expect(updated).toEqual([{ size: 10 }])
      expect(inserted).toEqual([{ changes: 0 }])
    }
    expect(await prepared(older)).toHaveLength(3)
  })

  const retype = (type: string) =>
    newer.query(`ALTER TABLE prepared_fruit ALTER COLUMN size TYPE ${type}`)

  it('runs a statement again, unprepared, when a column it reads changed type', async () => {
    const older = await open(true)
    const read = 'SELECT size FROM prepared_fruit WHERE id = ?'
    await times(30, () => older.query(read, [1]))
    await retype('TEXT')
    expect(await older.query(read, [1])).toEqual([{ size: '10' }])
    expect(await prepared(older)).toHaveLength(1)
    await times(30, () => older.query(read, [1]))
  })

  it.each([
    ['TEXT', '10', '10'],
    ['TEXT', '10', 'ten'],
    ['BIGINT', 10, 3_000_000_000]
  ])('takes a parameter of the new type after a change to %s (%s, then %s)', async (type, was, is) => {
    const older = await open(true)
    const find = 'SELECT id FROM prepared_fruit WHERE size = ?'
    const write = 'UPDATE prepared_fruit SET size = ? WHERE id = ?'
    const writeAndFind = () =>
      older.transaction(async (tx) => {
        await tx.query(write, [is, 1])
        return await tx.query(find, [is])
      })
    await times(30, () => older.query(write, [was, 1]))
    await times(30, () => older.query(find, [was]))
    await retype(type)
    expect(await older.query(find, [is])).toEqual(is === was ? [{ id: 1 }] : [])
    expect(await writeAndFind()).toEqual([{ id: 1 }])
  })

  it('runs a whole transaction again when several of its statements broke, or it hid the failure', async () => {
    const older = await open(true)
    let hidden = 0
    const run = () =>
      older.transaction(async (tx) => {
        await tx.query('UPDATE prepared_fruit SET note = ? WHERE id = ?', ['seen', 1])
        for (const name of ['a', 'b', 'c', 'd']) {
          await tx.query(`SELECT size AS ${name} FROM prepared_fruit WHERE id = ?`, [1])
        }
      })
    const hiding = () =>
      older.transaction(async (tx) => {
        await tx.query('UPDATE prepared_fruit SET note = ? WHERE id = ?', ['kept', 1])
        await tx.query('SELECT size AS e FROM prepared_fruit WHERE id = ?', [1]).catch(() => {
          hidden++
        })
        // Succeeds in an aborted transaction, too, so it is no sign that this one recovered.
        await tx.query('/* nothing */')
      })
    const note = async () => (await newer.query('SELECT note FROM prepared_fruit'))[0]?.note
    await times(30, run)
    await times(30, hiding)
    await newer.query("UPDATE prepared_fruit SET note = 'ripe'")
    await retype('TEXT')
    await run()
    expect(await note()).toBe('seen')
    await hiding()
    expect(hidden).toBe(1)
    expect(await note()).toBe('kept')
  })

  // As the callers that let one optional step fail alone.
  const inSavepoint = async (tx: CloudDatabase, sql: string, params: unknown[]) => {
    await tx.query('SAVEPOINT step')
    try {
      await tx.query(sql, params)
      await tx.query('RELEASE SAVEPOINT step')
      return 'ok'
    } catch {
      await tx.query('ROLLBACK TO SAVEPOINT step')
      await tx.query('RELEASE SAVEPOINT step')
      return 'failed'
    }
  }
  const timesRun = async (database: CloudDatabase, statement: string) =>
    Number(
      (
        await database.query(
          `SELECT generic_plans + custom_plans AS n FROM pg_prepared_statements
           WHERE statement = '${statement.replace('?', '$1')}'`
        )
      )[0]?.n
    )

  it('runs a transaction once when a savepoint took a bad value back, and keeps the statement', async () => {
    const older = await open(true)
    const find = 'SELECT id FROM prepared_fruit WHERE size = ?'
    await times(30, () => older.query(find, [10]))
    let runs = 0
    const outcome = await older.transaction(async (tx) => {
      runs++
      await tx.query('UPDATE prepared_fruit SET note = ? WHERE id = ?', ['kept', 1])
      return await inSavepoint(tx, find, ['ten'])
    })
    expect({ outcome, runs }).toEqual({ outcome: 'failed', runs: 1 })
    expect(await newer.query('SELECT note FROM prepared_fruit')).toEqual([{ note: 'kept' }])
    // The transaction's own error after that is its own, too.
    const failing = older.transaction(async (tx) => {
      runs++
      await inSavepoint(tx, find, ['ten'])
      throw new Error('changed_my_mind')
    })
    await expect(failing).rejects.toThrow('changed_my_mind')
    expect(runs).toBe(2)
    const before = await timesRun(older, find)
    await older.query(find, [10])
    expect(await timesRun(older, find)).toBe(before + 1)
  })

  it('runs unprepared from the next time on when a savepoint hid a type change', async () => {
    const older = await open(true)
    const read = 'SELECT size FROM prepared_fruit WHERE id = ?'
    await times(30, () => older.query(read, [1]))
    await retype('TEXT')
    const step = () => older.transaction((tx) => inSavepoint(tx, read, [1]))
    expect(await step()).toBe('failed')
    expect(await step()).toBe('ok')
  })

  it('recovers from a type change when the caller wraps the error', async () => {
    const older = await open(true)
    const read = 'SELECT size FROM prepared_fruit WHERE id = ?'
    const wrapped = () =>
      older.transaction(async (tx) => {
        try {
          return await tx.query(read, [1])
        } catch {
          throw new Error('lookup_failed')
        }
      })
    await times(30, wrapped)
    await retype('TEXT')
    expect(await wrapped()).toEqual([{ size: '10' }])
  })

  it('logs once a minute what it holds and did', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined)
    try {
      const older = await open(true)
      const read = 'SELECT size FROM prepared_fruit WHERE id = ?'
      await times(30, () => older.query(read, [1]))
      await retype('TEXT')
      await older.query(read, [1])
      vi.advanceTimersByTime(60_000)
      expect(info.mock.calls.map(([line]) => JSON.parse(String(line)))).toEqual([
        {
          event: 'orca_prepared-test_prepared_statements',
          remembered: 0,
          characters: read.length + 1,
          forgotten: 1,
          preparedRuns: 12,
          otherRuns: 19,
          reruns: 1
        }
      ])
    } finally {
      vi.useRealTimers()
    }
  })

  it("passes on a caller's own mistake and keeps the statement prepared", async () => {
    const older = await open(true)
    const find = 'SELECT id FROM prepared_fruit WHERE size = ?'
    await times(30, () => older.query(find, [10]))
    let runs = 0
    const inTransaction = older.transaction((tx) => {
      runs++
      return tx.query(find, ['ten'])
    })
    await expect(inTransaction).rejects.toMatchObject({ code: '22P02' })
    expect(runs).toBe(2)
    await expect(older.query(find, ['ten'])).rejects.toMatchObject({ code: '22P02' })
    const before = await timesRun(older, find)
    await older.query(find, [10])
    expect(await timesRun(older, find)).toBe(before + 1)
  })
})
