import { Client, Pool, types, type PoolClient } from 'pg'
import TypeOverrides from 'pg/lib/type-overrides'
import {
  EngineError,
  type Database,
  type EngineConfig,
  type Queryable,
  type SqlRow
} from '../contracts'
import { explainDatabaseError, type DatabaseName } from './explain-database-error'
import { readSchemaVersion, runMigrations } from './migrate'

function refuseFactory(database: string | undefined): void {
  if (database?.toLowerCase() === 'factory') {
    throw new EngineError('invalid', 'The Quibo engine never uses the "factory" database')
  }
}

function assertUsableDsn(dsn: string): void {
  const url = URL.canParse(dsn) ? new URL(dsn) : null
  if (!url || !['postgres:', 'postgresql:'].includes(url.protocol) || url.pathname.length < 2) {
    throw new EngineError('invalid', 'The DSN must be a postgres:// URL that names a database')
  }
  // Ask pg itself, so the check sees the same database name the connection would.
  refuseFactory(new Client({ connectionString: dsn }).database)
}

// int8 and numeric fit a JS number at this scale; the contracts type them as number.
const numberTypes = new TypeOverrides()
numberTypes.setTypeParser(types.builtins.INT8, Number)
numberTypes.setTypeParser(types.builtins.NUMERIC, Number)

const RERUNNABLE = new Set(['40001', '40P01'])
const ATTEMPTS = 3

function queryable(client: Pool | PoolClient): Queryable {
  return {
    query: async <Row extends SqlRow = SqlRow>(sql: string, params?: unknown[]) =>
      (await client.query<Row>(sql, params)).rows
  }
}

export function createDatabase(
  context: { config: Pick<EngineConfig, 'dsn'> },
  name: DatabaseName = 'local'
): Database {
  const { dsn } = context.config
  assertUsableDsn(dsn)
  // An unreachable central host must read as offline, not hang.
  const server = { connectionString: dsn, connectionTimeoutMillis: 10_000 }
  const pool = new Pool({ ...server, types: numberTypes })
  // Without a listener a dropped idle connection crashes the process.
  pool.on('error', (error) => console.error('quibo-engine database:', error.message))
  let closing: Promise<void> | undefined

  /** A login revoked under an open connection only shows up as "permission denied". */
  const explain = async (error: unknown): Promise<unknown> => {
    if (error instanceof Error && 'code' in error && error.code === '42501') {
      const probe = new Client(server)
      try {
        await probe.connect()
      } catch (refused) {
        const explained = explainDatabaseError(refused, name)
        return explained instanceof EngineError ? explained : error
      } finally {
        await probe.end().catch(() => {})
      }
    }
    return explainDatabaseError(error, name)
  }
  const explained = <T>(work: Promise<T>): Promise<T> =>
    work.catch(async (error: unknown) => {
      throw await explain(error)
    })

  const attempt = async <T>(work: (tx: Queryable) => Promise<T>): Promise<T> => {
    const client = await explained(pool.connect())
    let broken = false
    // The pool only listens while idle; unheard, a lost connection ends the process.
    const lost = (error: Error): void => {
      broken = true
      console.error('quibo-engine database:', error.message)
    }
    client.on('error', lost)
    try {
      await client.query('BEGIN')
      const result = await work(queryable(client))
      await client.query('COMMIT')
      return result
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {
        broken = true
      })
      throw await explain(error)
    } finally {
      client.removeListener('error', lost)
      client.release(broken)
    }
  }

  const transaction: Database['transaction'] = async (work, options) => {
    for (let tries = 1; ; tries++) {
      try {
        return await attempt(work)
      } catch (error) {
        const code = error instanceof Error && 'code' in error ? String(error.code) : ''
        if (options?.rerun === false || tries === ATTEMPTS || !RERUNNABLE.has(code)) {
          throw error
        }
        // Jitter, so the two sides do not collide again.
        await new Promise((resolve) => setTimeout(resolve, tries * (10 + Math.random() * 20)))
      }
    }
  }

  const pooled = queryable(pool)
  return {
    query: <Row extends SqlRow = SqlRow>(sql: string, params?: unknown[]) =>
      explained(pooled.query<Row>(sql, params)),
    transaction,
    migrate: () =>
      transaction(async (tx) => {
        // A connection pooler can map another name onto factory.
        const [row] = await tx.query<{ name: string }>('SELECT current_database() AS name')
        refuseFactory(row?.name)
        await runMigrations(tx)
      }),
    schemaVersion: () => explained(readSchemaVersion(pooled)),
    close: () => (closing ??= pool.end())
  }
}
