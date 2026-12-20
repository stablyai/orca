import { randomBytes } from 'node:crypto'
import { Client } from 'pg'
import { TEST_DSN_ENV } from '../../contracts'
import { TEST_RUN_ENV, testDatabasePrefix } from './temporary-database'

// Why: per-file hooks miss databases when setup throws before keeping the handle, or a hook times out or a worker dies.
export default function setup(): () => Promise<void> {
  const runId = randomBytes(6).toString('hex')
  process.env[TEST_RUN_ENV] = runId
  return () => dropRunDatabases(runId)
}

/** Drops only what this run created: other runs may share the server. */
async function dropRunDatabases(runId: string): Promise<void> {
  const dsn = process.env[TEST_DSN_ENV]
  if (!dsn) {
    return
  }
  const client = new Client({ connectionString: dsn })
  await client.connect()
  try {
    const { rows } = await client.query<{ datname: string }>(
      'SELECT datname FROM pg_database WHERE starts_with(datname, $1)',
      [testDatabasePrefix(runId)]
    )
    for (const { datname } of rows) {
      await client.query(`DROP DATABASE IF EXISTS ${datname} WITH (FORCE)`)
    }
  } finally {
    await client.end()
  }
}
