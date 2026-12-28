import { catalogObjectPresence, type SchemaCatalogQuery } from './catalog-object-precheck.js'
import { requireSchemaLockTarget, type SchemaLockTarget } from './schema-lock-target.js'

const COLUMN_LOCK_TIMEOUT_MS = 250
const DEFAULT_DEADLINE_MS = 20_000
const POLL_BASE_MS = 100
const RETRYABLE_COLUMN_CODES = new Set(['55P03', '40P01'])

type OnlineTarget = Extract<SchemaLockTarget, { table: string }>
type OnlineStatement = { sql: string; target: OnlineTarget }

export type OnlineSchemaOptions = {
  eventPrefix: string
  deadlineMs?: number
  now?: () => number
  wait?: (delayMs: number) => Promise<void>
}

const CONCURRENT_INDEX = /^\s*CREATE\s+(?:UNIQUE\s+)?INDEX\s+CONCURRENTLY\b/i
const INDEX_BUILDING = `SELECT 1 FROM pg_catalog.pg_stat_progress_create_index
WHERE relid = to_regclass($1)`
// Schema-scoped: builders of the same table in two schemas do not wait for each other.
const BUILD_LOCK = "hashtext('online-schema:' || current_schema())"

function onlineStatement(sql: string): OnlineStatement {
  const target = requireSchemaLockTarget(sql)
  const online =
    target?.kind === 'column' || (target?.kind === 'index' && CONCURRENT_INDEX.test(sql))
  if (!online) {
    throw new Error(`not_an_online_schema_statement: ${sql}`)
  }
  return { sql, target: target as OnlineTarget }
}

function errorCode(error: unknown): string {
  return String((error as { code?: unknown } | null)?.code)
}

// Additive schema for a table in use. Nothing is sent once every object is present, so a settled
// boot takes no relation lock. A missing column fails the boot, because queries name it; a missing
// index is logged and left for the next boot, because queries are only slower without it.
// `query` must keep one session, with no transaction open.
export async function applyOnlineSchema(
  statements: string[],
  query: SchemaCatalogQuery,
  options: OnlineSchemaOptions
): Promise<void> {
  const now = options.now ?? Date.now
  const pause = options.wait ?? ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms)))
  const deadlineAt = now() + (options.deadlineMs ?? DEFAULT_DEADLINE_MS)
  const warn = (event: string, detail: Record<string, unknown>): void =>
    console.warn(JSON.stringify({ event: `${options.eventPrefix}_${event}`, ...detail }))

  const missing = async (all: OnlineStatement[]): Promise<OnlineStatement[]> => {
    const found: OnlineStatement[] = []
    for (const statement of all) {
      const { present, indisvalid } = await catalogObjectPresence(query, statement.target)
      if (!present || indisvalid === false) {
        found.push(statement)
      }
    }
    return found
  }

  const addColumn = async ({ sql, target }: OnlineStatement): Promise<void> => {
    // Queries queue behind a waiting ALTER, so give up quickly and let them through between tries.
    await query(`SET lock_timeout = ${COLUMN_LOCK_TIMEOUT_MS}`, [])
    for (let attempt = 1; ; attempt++) {
      try {
        await query(sql, [])
        return
      } catch (error) {
        if (!RETRYABLE_COLUMN_CODES.has(errorCode(error)) || now() >= deadlineAt) {
          throw error
        }
        warn('online_column_retry', { name: target.name, code: errorCode(error), attempt })
        await pause(POLL_BASE_MS * Math.min(attempt, 10))
      }
    }
  }

  const buildIndex = async ({ sql, target }: OnlineStatement): Promise<void> => {
    try {
      if ((await query(INDEX_BUILDING, [target.table])).length > 0) {
        throw Object.assign(new Error('index_build_in_progress'), { code: 'in_progress' })
      }
      // A concurrent build waits for older transactions while writers carry on, so only the
      // overall deadline bounds it: a lock timeout here would leave an invalid index behind.
      await query('SET lock_timeout = 0', [])
      await query(`SET statement_timeout = ${Math.max(1, deadlineAt - now())}`, [])
      const { present } = await catalogObjectPresence(query, target)
      // IF NOT EXISTS accepts the invalid remains of an interrupted build, which no query can use.
      if (present) {
        const name = `"${target.name.replaceAll('"', '""')}"`
        await query(`DROP INDEX CONCURRENTLY IF EXISTS ${name}`, [])
      }
      await query(sql, [])
    } catch (error) {
      warn('online_index_unbuilt', { name: target.name, code: errorCode(error) })
    } finally {
      await query('SET statement_timeout = 0', [])
    }
  }

  const wanted = statements.map(onlineStatement)
  let locked = false
  try {
    for (;;) {
      if ((await missing(wanted)).length === 0) {
        return
      }
      // Never block on this lock: a waiting statement holds a snapshot, and the build that owns
      // the lock would wait for that snapshot in turn.
      const [row] = await query(`SELECT pg_try_advisory_lock(${BUILD_LOCK}) AS locked`, [])
      locked = row?.locked === true
      if (locked || now() >= deadlineAt) {
        break
      }
      await pause(POLL_BASE_MS)
    }
    for (const statement of await missing(wanted)) {
      if (statement.target.kind === 'column') {
        await addColumn(statement)
      } else if (locked) {
        await buildIndex(statement)
      } else {
        warn('online_index_unbuilt', { name: statement.target.name, code: 'build_lock_held' })
      }
    }
  } finally {
    if (locked) {
      await query(`SELECT pg_advisory_unlock(${BUILD_LOCK})`, []).catch(() => undefined)
    }
  }
}
