import { catalogObjectPresence, type SchemaCatalogQuery } from './catalog-object-precheck.js'
import {
  requireSchemaLockTarget,
  sqlWithoutComments,
  type SchemaLockTarget
} from './schema-lock-target.js'

const RETRYABLE_SCHEMA_CODES = new Set(['57014'])
const LOCK_NOT_AVAILABLE = '55P03'
const DEFAULT_RETRY_DEADLINE_MS = 30_000
const RETRY_BASE_DELAY_MS = 250
const RETRY_MAX_DELAY_MS = 2_000
const DEFAULT_EVENT_PREFIX = 'orca_relay_postgres_schema'

export type SchemaStartupOptions = {
  // Enables the catalog pre-check. Without it every lock-taking statement is sent as before.
  catalogQuery?: SchemaCatalogQuery
  eventPrefix?: string
  now?: () => number
  random?: () => number
  retryDeadlineMs?: number
  // Only for a caller with no catalog pre-check, where a lock timeout still says nothing about
  // whether the object exists.
  retryLockTimeout?: boolean
  wait?: (delayMs: number) => Promise<void>
}

export type SchemaApplySummary = { ran: number; skipped: number; deferred: number }

function retryDelayMs(attempt: number, random: () => number): number {
  const ceiling = Math.min(RETRY_BASE_DELAY_MS * 2 ** (attempt - 1), RETRY_MAX_DELAY_MS)
  return Math.ceil(ceiling * (0.5 + random() * 0.5))
}

function wait(delayMs: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, delayMs))
}

const CREATE_TABLE_IF_NOT_EXISTS = /^CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS\b/i
const CREATE_INDEX_IF_NOT_EXISTS = /^CREATE\s+(?:UNIQUE\s+)?INDEX\s+IF\s+NOT\s+EXISTS\b/i
const ALTER_TABLE_ADD_CONSTRAINT = /^ALTER\s+TABLE\s+\S+\s+ADD\s+CONSTRAINT\b/i
const DROP_INDEX_IF_EXISTS = /^DROP\s+INDEX\s+(?:CONCURRENTLY\s+)?IF\s+EXISTS\b/i

// Leading schema-deferrable marker permits deferral only for idempotent DDL with no later boot dependency.
// Read raw text because classification strips comments; next boot retries unapplied work.
const DEFERRABLE = /^\s*--[^\n]*\bschema-deferrable\b/

export function schemaDeferrable(statement: string): boolean {
  return DEFERRABLE.test(statement)
}

// Concurrent CREATE losers can hit catalog 23505 or repeated name-check 42710/42P07; the next attempt is a no-op.
function concurrentCreateCollision(
  value: { code?: unknown; constraint?: unknown },
  sql: string
): boolean {
  if (CREATE_TABLE_IF_NOT_EXISTS.test(sql)) {
    return (
      (value.code === '23505' && value.constraint === 'pg_type_typname_nsp_index') ||
      value.code === '42710' ||
      value.code === '42P07'
    )
  }
  if (CREATE_INDEX_IF_NOT_EXISTS.test(sql)) {
    return (
      (value.code === '23505' && value.constraint === 'pg_class_relname_nsp_index') ||
      value.code === '42P07'
    )
  }
  return false
}

function constraintAlreadyApplied(error: unknown, sql: string): boolean {
  return (
    ALTER_TABLE_ADD_CONSTRAINT.test(sql) && (error as { code?: unknown } | null)?.code === '42710'
  )
}

// IF EXISTS resolves before locking; another director’s DROP can commit between them and produce benign 42704.
function dropAlreadyApplied(error: unknown, sql: string): boolean {
  return DROP_INDEX_IF_EXISTS.test(sql) && (error as { code?: unknown } | null)?.code === '42704'
}

function retryableSchemaError(error: unknown, sql: string): boolean {
  const value = (error as { code?: unknown; constraint?: unknown } | null) ?? {}
  return RETRYABLE_SCHEMA_CODES.has(String(value.code)) || concurrentCreateCollision(value, sql)
}

// Precheck immediately before each statement so prior creates in this boot are visible.
async function nothingToDo(
  target: SchemaLockTarget | undefined,
  options: SchemaStartupOptions,
  eventPrefix: string
): Promise<boolean> {
  const catalogQuery = options.catalogQuery
  if (!catalogQuery || !target) {
    return false
  }
  const presence = await catalogObjectPresence(catalogQuery, target)
  if (presence.present !== (target.skipWhen === 'present')) {
    return false
  }
  console.log(
    JSON.stringify({
      event: `${eventPrefix}_object_${target.skipWhen}`,
      kind: target.kind,
      table: target.kind === 'index-by-name' ? undefined : target.table,
      name: target.name,
      indisvalid: presence.indisvalid
    })
  )
  return true
}

type StatementOutcome = keyof SchemaApplySummary

type SchemaRun = {
  query: (statement: string) => Promise<unknown>
  options: SchemaStartupOptions
  eventPrefix: string
  now: () => number
  random: () => number
  pause: (delayMs: number) => Promise<void>
  deadlineAt: number
}

// Whether the statement may wait for the next boot. Logs either way.
function deferredAfterLockTimeout(
  statement: string,
  sql: string,
  target: SchemaLockTarget | undefined,
  eventPrefix: string
): boolean {
  // Deferrable DDL yields instead of restarting every director into the same continuously written table’s lock queue.
  if (schemaDeferrable(statement)) {
    console.warn(
      JSON.stringify({
        event: `${eventPrefix}_object_deferred`,
        code: LOCK_NOT_AVAILABLE,
        kind: target?.kind,
        name: target?.name,
        statement: sql.split('\n')[0],
        detail: 'could not take its lock; left unapplied for the next boot to retry'
      })
    )
    return true
  }
  console.error(
    JSON.stringify({
      event: `${eventPrefix}_lock_timeout`,
      code: LOCK_NOT_AVAILABLE,
      statement: sql.split('\n')[0],
      detail: 'boot-time DDL could not take its lock; retrying would requeue every writer'
    })
  )
  return false
}

// One statement, retried until it is settled or the deadline of the whole run has passed.
async function applyStatement(statement: string, run: SchemaRun): Promise<StatementOutcome> {
  const { options, eventPrefix } = run
  // Throws when an index or column statement's target cannot be read, rather than sending it
  // unchecked into the lock queue.
  const target = requireSchemaLockTarget(statement)
  if (await nothingToDo(target, options, eventPrefix)) {
    return 'skipped'
  }
  const sql = sqlWithoutComments(statement)
  let attempt = 1
  while (true) {
    try {
      await run.query(statement)
      return 'ran'
    } catch (error) {
      if (constraintAlreadyApplied(error, sql) || dropAlreadyApplied(error, sql)) {
        return 'skipped'
      }
      const code = String((error as { code?: unknown } | null)?.code)
      // Prechecked missing objects lost the lock queue; retries would park writers for another timeout, so fail once.
      if (code === LOCK_NOT_AVAILABLE && !options.retryLockTimeout) {
        if (deferredAfterLockTimeout(statement, sql, target, eventPrefix)) {
          return 'deferred'
        }
        throw error
      }
      // Re-ask catalog after concurrent creation; retrying CREATE INDEX re-takes SHARE for an existing object.
      if (
        concurrentCreateCollision((error as { code?: unknown; constraint?: unknown }) ?? {}, sql) &&
        (await nothingToDo(target, options, eventPrefix))
      ) {
        return 'skipped'
      }
      const remainingMs = run.deadlineAt - run.now()
      const retryable =
        retryableSchemaError(error, sql) ||
        (code === LOCK_NOT_AVAILABLE && options.retryLockTimeout === true)
      if (!retryable || remainingMs <= 0) {
        if (retryable) {
          console.warn(
            JSON.stringify({ event: `${eventPrefix}_retry_exhausted`, code, attempts: attempt })
          )
        }
        throw error
      }
      const delayMs = Math.min(remainingMs, retryDelayMs(attempt, run.random))
      console.warn(JSON.stringify({ event: `${eventPrefix}_retry`, code, attempt, delayMs }))
      await run.pause(delayMs)
      attempt += 1
    }
  }
}

export async function applyPostgresSchema(
  statements: string[],
  query: (statement: string) => Promise<unknown>,
  options: SchemaStartupOptions = {}
): Promise<SchemaApplySummary> {
  const eventPrefix = options.eventPrefix ?? DEFAULT_EVENT_PREFIX
  const now = options.now ?? Date.now
  const run: SchemaRun = {
    query,
    options,
    eventPrefix,
    now,
    random: options.random ?? Math.random,
    pause: options.wait ?? wait,
    deadlineAt: now() + (options.retryDeadlineMs ?? DEFAULT_RETRY_DEADLINE_MS)
  }
  const summary: SchemaApplySummary = { ran: 0, skipped: 0, deferred: 0 }
  for (const statement of statements) {
    summary[await applyStatement(statement, run)] += 1
  }
  console.log(JSON.stringify({ event: `${eventPrefix}_applied`, ...summary }))
  return summary
}
