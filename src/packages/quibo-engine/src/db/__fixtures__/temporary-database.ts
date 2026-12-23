import { randomBytes } from 'node:crypto'
import { Client } from 'pg'
import { TEST_DSN_ENV, type Database, type Queryable } from '../../contracts'
import { createDatabase } from '..'

export const TEST_RUN_ENV = 'QUIBO_ENGINE_TEST_RUN_ID'

export function testDatabasePrefix(runId: string | undefined): string {
  return runId ? `quibo_test_${runId}_` : 'quibo_test_'
}

export type TemporaryDatabase = {
  dsn: string
  db: Database
  /** Another pool on the same database, as a second engine process would open. */
  connect: () => Database
  drop: () => Promise<void>
}

async function admin(dsn: string, sql: string): Promise<void> {
  const client = new Client({ connectionString: dsn })
  await client.connect()
  try {
    await client.query(sql)
  } finally {
    await client.end()
  }
}

/** Creates an empty database next to QUIBO_ENGINE_TEST_DSN; call drop() when done. */
export async function createTemporaryDatabase(): Promise<TemporaryDatabase> {
  const adminDsn = process.env[TEST_DSN_ENV]
  if (!adminDsn) {
    throw new Error(`Set ${TEST_DSN_ENV} to an admin postgres:// URL`)
  }
  const name = `${testDatabasePrefix(process.env[TEST_RUN_ENV])}${randomBytes(8).toString('hex')}`
  await admin(adminDsn, `CREATE DATABASE ${name}`)
  const url = new URL(adminDsn)
  url.pathname = `/${name}`
  const dsn = url.toString()
  const opened: Database[] = []
  const connect = (): Database => {
    const db = createDatabase({ config: { dsn } })
    opened.push(db)
    return db
  }
  return {
    dsn,
    db: connect(),
    connect,
    drop: async () => {
      await Promise.all(opened.map((db) => db.close()))
      await admin(adminDsn, `DROP DATABASE IF EXISTS ${name} WITH (FORCE)`)
    }
  }
}

/** Turns Auto-start on, for a test that is not about waiting for Launch. */
export const startNewTickets = (db: Queryable): Promise<unknown> =>
  db.query('INSERT INTO auto_start_settings (enabled) VALUES (true)')
