import type { SqliteRow } from '../sqlite/sqlite-statement'
import type Database from '../sqlite/sync-database'
import { extractString } from '#shared/text/trimmed-string'
import { ensureNumber } from '../usage/source-input/usage-record-coercion'
import { parseOpenCodeUsageRow } from './opencode-usage-row-parsing'
import { columnExists, tableExists } from '../sqlite/sqlite-schema-probes'

export type OpenCodeUsageRow = {
  id: string
  session_id: string
  time_created: number
  time_updated: number | null
  data: string | Record<string, unknown>
  directory: string | null
  title: string | null
  worktree: string | null
  session_model: string | null
}

type OpenCodeSessionUsageRow = OpenCodeSessionTokens & {
  id: string
  session_id: string
  time_created: number
  time_updated: number | null
  directory: string | null
  title: string | null
  worktree: string | null
  session_model: string | null
  fork_session_id: string | null
  cost: number
}

// OpenCode 2 freezes session after copying to session_v2; prioritize live rows without double-counting.
const SESSION_TABLES_BY_PRIORITY = ['session_v2', 'session'] as const

// Prefer live metadata; legacy rows fill NULLs using these defaults for absent columns.
const SESSION_METADATA_COLUMNS: Record<string, string> = {
  project_id: 'NULL',
  directory: 'NULL',
  title: 'NULL',
  model: 'NULL',
  fork_session_id: 'NULL',
  time_created: '0',
  time_updated: 'NULL'
}

// The AI Vault session list sums these too, so its totals match Stats & Usage.
const SESSION_TOKEN_COLUMNS = [
  'tokens_input',
  'tokens_output',
  'tokens_reasoning',
  'tokens_cache_read',
  'tokens_cache_write'
] as const

export type OpenCodeSessionTokens = Record<(typeof SESSION_TOKEN_COLUMNS)[number], number>

export function sessionTokenTotal(row: OpenCodeSessionTokens): number {
  return SESSION_TOKEN_COLUMNS.reduce((total, column) => total + row[column], 0)
}

// Merge usage per column, not per row.
const SESSION_USAGE_COLUMNS = ['cost', ...SESSION_TOKEN_COLUMNS] as const

const HAS_SESSION_USAGE = `(${SESSION_TOKEN_COLUMNS.map((name) => `s.${name}`).join(' + ')} > 0 OR s.cost > 0)`

type SessionContributor = { table: string; alias: string }

function columnRef(
  db: Database.Database,
  contributor: SessionContributor,
  name: string
): string | null {
  return columnExists(db, contributor.table, name) ? `${contributor.alias}.${name}` : null
}

// Frozen legacy metadata can outlive migration; use it only where live values are NULL.
function buildMetadataExpression(
  db: Database.Database,
  contributors: readonly SessionContributor[],
  name: string
): string {
  const fallback = SESSION_METADATA_COLUMNS[name] ?? 'NULL'
  const refs = contributors
    .map((contributor) => columnRef(db, contributor, name))
    .filter((ref) => ref !== null)
  if (refs.length === 0 || contributors.length === 1) {
    return refs[0] ?? fallback
  }
  return `COALESCE(${[...refs, fallback].join(', ')})`
}

// Migration may drop undecodable messages, then live totals grow: each column’s MAX preserves
// the strongest recorded lower bound without a winning row zeroing other cost/token columns.
function buildUsageExpression(
  db: Database.Database,
  contributors: readonly SessionContributor[],
  name: string
): string {
  const refs = contributors
    .map((contributor) => columnRef(db, contributor, name))
    .filter((ref) => ref !== null)
  if (refs.length === 0 || contributors.length === 1) {
    return refs[0] ?? '0'
  }
  // Outer joins yield NULL for absent generations; SQLite scalar MAX propagates NULL.
  const guarded = refs.map((ref) => `COALESCE(${ref}, 0)`)
  return guarded.length === 1 ? (guarded[0] ?? '0') : `MAX(${guarded.join(', ')})`
}

function listSessionTables(db: Database.Database): string[] {
  return SESSION_TABLES_BY_PRIORITY.filter(
    (table) => tableExists(db, table) && columnExists(db, table, 'id')
  )
}

function buildSessionTableSelect(
  db: Database.Database,
  tables: readonly string[],
  index: number
): string {
  const table = tables[index] ?? ''
  // Higher-priority holders exclude this row, so only lower generations can contribute.
  const contributors: SessionContributor[] = [
    { table, alias: 't' },
    ...tables
      .slice(index + 1)
      .map((other, offset) => ({ table: other, alias: `o${index + offset + 1}` }))
  ]
  const columns = [
    ...Object.keys(SESSION_METADATA_COLUMNS).map(
      (name) => `${buildMetadataExpression(db, contributors, name)} AS ${name}`
    ),
    ...SESSION_USAGE_COLUMNS.map(
      (name) => `${buildUsageExpression(db, contributors, name)} AS ${name}`
    )
  ]
  const joins = contributors
    .slice(1)
    .map((other) => `LEFT JOIN ${other.table} ${other.alias} ON ${other.alias}.id = t.id`)
    .join(' ')
  // Each ID belongs to its highest-priority holder; lower selects exclude higher holders.
  const exclusions = tables
    .slice(0, index)
    .map((other) => `NOT EXISTS (SELECT 1 FROM ${other} o WHERE o.id = t.id)`)
    .join(' AND ')
  return `SELECT t.id, ${columns.join(', ')} FROM ${table} t${joins ? ` ${joins}` : ''}${exclusions ? ` WHERE ${exclusions}` : ''}`
}

function buildSessionSource(db: Database.Database, tables: readonly string[]): string {
  const selects = tables.map((_table, index) => buildSessionTableSelect(db, tables, index))
  return `(${selects.join(' UNION ALL ')})`
}

function getProjectJoin(db: Database.Database): string {
  return tableExists(db, 'project')
    ? 'LEFT JOIN project p ON p.id = s.project_id'
    : 'LEFT JOIN (SELECT NULL AS id, NULL AS worktree) p ON 1 = 0'
}

// json_valid guard: json_extract raises on malformed JSON, which would fail the whole scan.
function jsonExtractIfValid(column: string, path: string): string {
  return `CASE WHEN json_valid(${column}) THEN json_extract(${column}, '${path}') END`
}

function getAssistantSessionMessageCount(db: Database.Database): number {
  if (!tableExists(db, 'session_message')) {
    return 0
  }
  const hasInputTokens = `${jsonExtractIfValid('data', '$.tokens.input')} IS NOT NULL`
  const assistantPredicate = columnExists(db, 'session_message', 'type')
    ? `type = 'assistant' AND ${hasInputTokens}`
    : hasInputTokens
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SQLite aggregate rows are validated by the typed count field below.
  const row = db
    .prepare(`SELECT COUNT(*) AS count FROM session_message WHERE ${assistantPredicate}`)
    .get() as { count?: number } | undefined
  return row?.count ?? 0
}

// One generation’s usage columns suffice because merging fills each column independently.
function hasSessionUsageColumns(db: Database.Database, tables: readonly string[]): boolean {
  return tables.some((table) =>
    ['cost', 'tokens_input', 'tokens_output', 'tokens_reasoning', 'tokens_cache_read'].every(
      (columnName) => columnExists(db, table, columnName)
    )
  )
}

function getSessionUsageRowCount(db: Database.Database, sessionSource: string): number {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SQLite aggregate rows are validated by the typed count field below.
  const row = db
    .prepare(
      `SELECT COUNT(*) AS count
       FROM ${sessionSource} s
       WHERE ${HAS_SESSION_USAGE}`
    )
    .get() as { count?: number } | undefined
  return row?.count ?? 0
}

// ACP sessions leave session.model NULL until an explicit switch; assistant rows carry one unless
// the turn aborted first, so take the newest row that has a model.
function getLatestAssistantModelExpression(db: Database.Database): string {
  if (!tableExists(db, 'session_message') || !columnExists(db, 'session_message', 'type')) {
    return 'NULL'
  }
  const model = jsonExtractIfValid('sm.data', '$.model')
  // Correlated on purpose: OpenCode indexes (session_id, time_created, id), so each session stops
  // at its newest usable row, and COALESCE skips sessions that already name a model. A join over
  // every assistant row would parse every message blob on each scan.
  return `(SELECT ${model}
           FROM session_message sm
           WHERE sm.session_id = s.id AND sm.type = 'assistant'
             AND typeof(${model}) = 'text' AND TRIM(${model}) != ''
           ORDER BY sm.time_created DESC, sm.id DESC LIMIT 1)`
}

// Bounds memory on indexed databases and full table scans on unindexed ones.
const MESSAGE_SESSION_BATCH_SIZE = 500

type MessageUsageReader = (sessions: readonly OpenCodeSessionUsageRow[]) => Map<string, SqliteRow[]>

/** Reads each session's messages; SQLite picks the fields, so tool output never reaches JS. */
function createMessageUsageReader(db: Database.Database): MessageUsageReader {
  const usage = SESSION_USAGE_COLUMNS.map(
    (name) => `json_extract(m.data, '$.${name.replaceAll('_', '.')}') AS ${name}`
  )
  const prepareRead = (table: string, isUsage: string, model: string) => {
    if (!tableExists(db, table)) {
      return () => []
    }
    const statement = db.prepare(
      `SELECT m.session_id, m.time_created, ${model} AS model, ${usage.join(', ')}
       FROM ${table} m
       WHERE m.session_id IN (SELECT value FROM json_each(?))
         AND ${isUsage} AND ${jsonExtractIfValid('m.data', '$.tokens')} IS NOT NULL`
    )
    return (sessionIds: string): SqliteRow[] => statement.all(sessionIds)
  }
  const legacyModel = `CASE WHEN json_extract(m.data, '$.modelID') IS NOT NULL
         THEN json_object('id', json_extract(m.data, '$.modelID'),
                          'providerID', json_extract(m.data, '$.providerID')) END`
  const liveModel = "json_extract(m.data, '$.model')"
  const isLiveUsage = columnExists(db, 'session_message', 'type')
    ? "m.type IN ('assistant', 'compaction')"
    : 'TRUE'
  const isLegacyUsage = `${jsonExtractIfValid('m.data', '$.role')} = 'assistant'`
  const readLegacy = prepareRead('message', isLegacyUsage, legacyModel)
  const readLive = prepareRead('session_message', isLiveUsage, liveModel)
  return (sessions) => {
    const sessionIds = JSON.stringify(sessions.map((session) => session.id))
    const forkStarts = new Map(
      sessions
        .filter((session) => session.fork_session_id !== null)
        .map((session) => [session.id, session.time_created])
    )
    // OpenCode 2 forks start at zero, so like its own stats skip the history copied into them.
    const group = (rows: SqliteRow[]): Map<string, SqliteRow[]> =>
      Map.groupBy(
        rows.filter(
          (row) =>
            ensureNumber(row.time_created) >= (forkStarts.get(String(row.session_id)) ?? -Infinity)
        ),
        (row) => String(row.session_id)
      )
    // Migration leaves a frozen copy in `message`; a session's live rows replace it.
    return new Map([...group(readLegacy(sessionIds)), ...group(readLive(sessionIds))])
  }
}

/** OpenCode 1 forks copy older messages, time and usage included. */
function readCopiedMessageTimes(
  db: Database.Database,
  sessionSource: string
): Set<SqliteRow[string]> {
  const rows = ['message', 'session_message']
    .filter((table) => tableExists(db, table))
    .flatMap((table) =>
      db
        .prepare(
          `SELECT DISTINCT m.time_created
           FROM ${table} m
           JOIN ${sessionSource} s ON s.id = m.session_id
           WHERE s.fork_session_id IS NULL AND m.time_created < s.time_created`
        )
        .all()
    )
  return new Set(rows.map((row) => row.time_created))
}

function isCountedCopy(counted: Set<string>, key: string, predatesSession: boolean): boolean {
  const duplicate = predatesSession && counted.has(key)
  counted.add(key)
  return duplicate
}

/** Messages name the day and model; the session keeps what none of them holds, e.g. undone turns. */
function splitSessionUsage(
  session: OpenCodeSessionUsageRow,
  messages: readonly SqliteRow[],
  copiedTimes: ReadonlySet<SqliteRow[string]>,
  counted: Set<string>
): OpenCodeSessionUsageRow[] {
  // Which day is unknown, and only the first one never moves.
  const rest = { ...session, time_updated: session.time_created || session.time_updated }
  const rows = [rest]
  for (const message of messages) {
    const time = ensureNumber(message.time_created)
    const model = extractString(message.model) ?? session.session_model
    const row = { ...session, time_created: time, time_updated: time, session_model: model }
    for (const column of SESSION_USAGE_COLUMNS) {
      row[column] = ensureNumber(message[column])
      rest[column] = Math.max(0, rest[column] - row[column])
    }
    if (copiedTimes.has(message.time_created)) {
      const key = JSON.stringify({ ...message, session_id: null })
      if (isCountedCopy(counted, key, time < session.time_created)) {
        continue
      }
    }
    rows.push(row)
  }
  // Subtracting float costs can leave a trace that is no real cost.
  rest.cost = rest.cost < 1e-6 ? 0 : rest.cost
  return rows
}

function* selectSessionUsageRows(
  db: Database.Database,
  sessionSource: string
): Generator<OpenCodeUsageRow> {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SELECT aliases match OpenCodeSessionUsageRow across supported schemas.
  const rows = db
    .prepare(
      `SELECT s.id, s.id AS session_id, s.time_created, s.time_updated,
              s.directory, s.title, p.worktree, s.fork_session_id,
              COALESCE(NULLIF(TRIM(s.model), ''), ${getLatestAssistantModelExpression(db)}) AS session_model,
              s.cost, s.tokens_input, s.tokens_output, s.tokens_reasoning, s.tokens_cache_read,
              s.tokens_cache_write
       FROM ${sessionSource} s
       ${getProjectJoin(db)}
       WHERE ${HAS_SESSION_USAGE}
       ORDER BY s.time_created, s.id`
    )
    .all() as OpenCodeSessionUsageRow[]

  const readMessages = createMessageUsageReader(db)
  const copiedTimes = readCopiedMessageTimes(db, sessionSource)
  const counted = new Set<string>()
  for (let start = 0; start < rows.length; start += MESSAGE_SESSION_BATCH_SIZE) {
    const batch = rows.slice(start, start + MESSAGE_SESSION_BATCH_SIZE)
    const messages = readMessages(batch)
    for (const session of batch) {
      for (const row of splitSessionUsage(
        session,
        messages.get(session.id) ?? [],
        copiedTimes,
        counted
      )) {
        yield {
          ...row,
          data: {
            cost: row.cost,
            tokens: {
              input: row.tokens_input,
              output: row.tokens_output,
              reasoning: row.tokens_reasoning,
              total: sessionTokenTotal(row),
              cache: {
                read: row.tokens_cache_read,
                write: row.tokens_cache_write
              }
            }
          }
        }
      }
    }
  }
}

export function selectUsageRows(db: Database.Database): Iterable<OpenCodeUsageRow> {
  const sessionTables = listSessionTables(db)
  if (sessionTables.length === 0) {
    return []
  }
  const sessionSource = buildSessionSource(db, sessionTables)

  // Session totals also hold usage that no message explains.
  if (hasSessionUsageColumns(db, sessionTables) && getSessionUsageRowCount(db, sessionSource) > 0) {
    return selectSessionUsageRows(db, sessionSource)
  }

  const projectJoin = getProjectJoin(db)

  if (getAssistantSessionMessageCount(db) > 0) {
    const assistantPredicate = columnExists(db, 'session_message', 'type')
      ? "sm.type = 'assistant'"
      : `${jsonExtractIfValid('sm.data', '$.tokens.input')} IS NOT NULL`
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SELECT aliases match OpenCodeUsageRow across supported schemas.
    return db
      .prepare(
        `SELECT sm.id, sm.session_id, sm.time_created, sm.time_updated, sm.data,
                s.directory, s.title, p.worktree, s.model AS session_model
         FROM session_message sm
         JOIN ${sessionSource} s ON s.id = sm.session_id
         ${projectJoin}
         WHERE ${assistantPredicate}
         ORDER BY sm.time_created, sm.id`
      )
      .all() as OpenCodeUsageRow[]
  }

  if (!tableExists(db, 'message')) {
    return []
  }

  const copiedTimes = readCopiedMessageTimes(db, sessionSource)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SELECT adds the owning session's creation time to OpenCodeUsageRow.
  const rows = db
    .prepare(
      `SELECT m.id, m.session_id, m.time_created, m.time_updated, m.data,
              s.directory, s.title, p.worktree, s.model AS session_model, s.time_created AS session_start
       FROM message m
       JOIN ${sessionSource} s ON s.id = m.session_id
       ${projectJoin}
       WHERE ${jsonExtractIfValid('m.data', '$.role')} = 'assistant'
       ORDER BY m.time_created, s.time_created, m.id`
    )
    .all() as (OpenCodeUsageRow & { session_start: number })[]
  if (copiedTimes.size === 0) {
    return rows
  }
  const counted = new Set<string>()
  return rows.filter((row) => {
    if (!copiedTimes.has(row.time_created)) {
      return true
    }
    // A fork can change message IDs and session metadata without changing the original usage.
    const usage = parseOpenCodeUsageRow({ ...row, session_model: null })
    if (!usage) {
      return false
    }
    const key = JSON.stringify({
      ...usage,
      sessionId: null,
      cwd: null,
      timestamp: row.time_created
    })
    return !isCountedCopy(counted, key, row.time_created < row.session_start)
  })
}
