import type Database from '../sqlite/sync-database'
import { tableExists } from '../opencode-usage/schema-helpers'
import type { CopilotUsageRow } from './types'

const EVENTS_TABLE = 'assistant_usage_events'
const SESSIONS_TABLE = 'sessions'

/**
 * Allowlist of numeric/identifier columns read from the event ledger. Free-text columns
 * (token_details_json, sessions.summary, any message body) are never selected: names come
 * only from this constant, so a newer schema cannot widen what Orca reads.
 */
const REQUIRED_EVENT_COLUMNS = ['id', 'session_id'] as const
const OPTIONAL_EVENT_COLUMNS = [
  'event_id',
  'model',
  'copilot_usage_model',
  'input_tokens',
  'output_tokens',
  'cache_read_tokens',
  'cache_write_tokens',
  'reasoning_tokens',
  'created_at'
] as const

export const COPILOT_SELECTED_COLUMNS: readonly string[] = [
  ...REQUIRED_EVENT_COLUMNS,
  ...OPTIONAL_EVENT_COLUMNS,
  'cwd'
]

function tableColumns(db: Database.Database, table: string): Set<string> {
  // Table names are module constants, never caller input.
  const names = new Set<string>()
  for (const row of db.prepare(`PRAGMA table_info(${table})`).all()) {
    if (typeof row.name === 'string') {
      names.add(row.name)
    }
  }
  return names
}

/** Builds the SELECT from probed columns so older or trimmed schemas read as NULL instead of failing. */
export function buildCopilotUsageRowsQuery(db: Database.Database): string | null {
  if (!tableExists(db, EVENTS_TABLE)) {
    return null
  }
  const eventColumns = tableColumns(db, EVENTS_TABLE)
  if (!REQUIRED_EVENT_COLUMNS.every((column) => eventColumns.has(column))) {
    return null
  }
  const selectList = [
    ...REQUIRED_EVENT_COLUMNS.map((column) => `e.${column} AS ${column}`),
    ...OPTIONAL_EVENT_COLUMNS.map((column) =>
      eventColumns.has(column) ? `e.${column} AS ${column}` : `NULL AS ${column}`
    )
  ]
  let join = ''
  const sessionColumns = tableExists(db, SESSIONS_TABLE)
    ? tableColumns(db, SESSIONS_TABLE)
    : new Set<string>()
  if (sessionColumns.has('id') && sessionColumns.has('cwd')) {
    selectList.push('s.cwd AS cwd')
    join = `LEFT JOIN ${SESSIONS_TABLE} s ON s.id = e.session_id`
  } else {
    selectList.push('NULL AS cwd')
  }
  // Stable ordering keeps incremental replays deterministic in tests.
  return `SELECT ${selectList.join(', ')} FROM ${EVENTS_TABLE} e ${join} ORDER BY e.id`
}

/** Streams rows so a large ledger is not materialized in one array. */
export function* iterateCopilotUsageRows(db: Database.Database): Generator<CopilotUsageRow> {
  const query = buildCopilotUsageRowsQuery(db)
  if (!query) {
    return
  }
  for (const row of db.prepare(query).iterate()) {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: The SELECT list above aliases exactly the CopilotUsageRow keys (absent columns as NULL); parsing coerces every value.
    yield row as CopilotUsageRow
  }
}

export function selectCopilotUsageRows(db: Database.Database): CopilotUsageRow[] {
  return [...iterateCopilotUsageRows(db)]
}
