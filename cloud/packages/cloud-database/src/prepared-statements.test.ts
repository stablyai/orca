import { tmpdir } from 'node:os'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { type CloudDatabase, openCloudDatabase } from './cloud-database.js'

const postgresUrl = process.env.ORCA_CLOUD_DATABASE_TEST_URL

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
  let newer: CloudDatabase

  beforeEach(async () => {
    newer = await open(false)
    await newer.query('DROP TABLE IF EXISTS prepared_fruit')
    await newer.query(
      'CREATE TABLE prepared_fruit (id INTEGER PRIMARY KEY, size INTEGER, note TEXT)'
    )
    await newer.query("INSERT INTO prepared_fruit VALUES (1, 10, 'ripe')")
  })

  afterEach(async () => {
    await newer.query('DROP TABLE IF EXISTS prepared_fruit')
    await Promise.all(opened.splice(0).map((database) => database.close()))
    vi.restoreAllMocks()
  })

  const retype = (type: string) =>
    newer.query(`ALTER TABLE prepared_fruit ALTER COLUMN size TYPE ${type}`)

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
})
