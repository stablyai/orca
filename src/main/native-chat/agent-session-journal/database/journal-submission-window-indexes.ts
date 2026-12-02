import type Database from '../../../sqlite/sync-database'

/** The queued card a send carried, as the operation window reads it. */
export const SEND_QUEUED_CARD_SQL = `(CASE WHEN json_valid(payload_json) THEN json_extract(payload_json,'$.queuedMessageId') END)`
/** A visible row a send can sit on (its prompt, the provider's copy, its turn): never a tool call
 *  or diff, which a long turn holds thousands of. */
export const SEND_PLACE_ROW_SQL = `hidden=0 AND (kind IS NULL OR kind NOT IN ('tool-call','diff'))`
/** Visible rows that can contribute to a conversation outline; skips tool-call and diff overflow rows. */
export const OUTLINE_SOURCE_ROW_SQL = `${SEND_PLACE_ROW_SQL} AND outline_source_json IS NOT NULL`
/** Settled send states that bot-group rooms render from journal history. */
export const SETTLED_SEND_STATE_SQL = `dispatch_state IN ('accepted','rejected')`
/** Root turn rows indexed by opener and sequence for earlier-operation range seeks. */
export const OPENER_TURN_ROW_SQL = `hidden=0 AND root=1 AND turn_id IS NOT NULL`
/** The settled send a queued card was consumed as, indexed without reading card bodies. */
export const QUEUE_CARD_CONSUMED_AS_SQL = `(CASE WHEN json_valid(payload_json) THEN json_extract(payload_json,'$.consumedAs') END)`
/** The turn row a send was answered in, as the operation window reads it. */
export const SEND_ANSWERED_TURN_SQL = `(CASE WHEN json_valid(payload_json) THEN json_extract(payload_json,'$.answeredInTurn.turnItemId') END)`
/** Matches a status row's usage-limit failure kind without indexing non-usage-limit statuses. */
export const JOURNAL_USAGE_LIMIT_STATUS_FAILURE_SQL = `(CASE WHEN json_valid(payload_json) THEN json_extract(payload_json,'$.body.failure.kind') END)='usageLimitReached'`

// No user_version change: older builds never name these indexes, and SQLite keeps them current on
// every write. They let a window through one turn find its sends without visiting every send.
const JOURNAL_BASELINE_LOOKUP_INDEXES = `
CREATE INDEX IF NOT EXISTS journal_submission_queued_card
  ON journal_submission_attempts(session_id, epoch, ${SEND_QUEUED_CARD_SQL}) WHERE current=1;
CREATE INDEX IF NOT EXISTS journal_submission_queued_card_settled
  ON journal_submission_attempts(session_id, epoch, ${SEND_QUEUED_CARD_SQL}) WHERE current=1 AND ${SETTLED_SEND_STATE_SQL};
CREATE INDEX IF NOT EXISTS journal_queue_consumed_as
  ON journal_queue_cards(session_id, epoch, message_id, ${QUEUE_CARD_CONSUMED_AS_SQL}) WHERE ${QUEUE_CARD_CONSUMED_AS_SQL} IS NOT NULL;
CREATE INDEX IF NOT EXISTS journal_submission_answered_turn
  ON journal_submission_attempts(session_id, epoch, ${SEND_ANSWERED_TURN_SQL}) WHERE current=1;
CREATE INDEX IF NOT EXISTS journal_submission_provider_item
  ON journal_submission_attempts(session_id, epoch, provider_item_id) WHERE current=1;
CREATE INDEX IF NOT EXISTS journal_items_send_place
  ON journal_items(session_id, epoch, sequence, item_id) WHERE ${SEND_PLACE_ROW_SQL};`

// Additive journal_items indexes added after v1.4.286: never built synchronously over an existing
// populated journal_items table, which would scan gigabytes before chats can open.
const DEFERRED_JOURNAL_ITEMS_INDEXES: readonly (readonly [name: string, sql: string])[] = [
  [
    'journal_items_usage_limit_status',
    `CREATE INDEX IF NOT EXISTS journal_items_usage_limit_status
      ON journal_items(session_id, epoch, turn_item_id, sequence, sequence_index, ordinal, item_id)
      WHERE hidden=0 AND root=1 AND kind='status' AND turn_item_id IS NOT NULL AND ${JOURNAL_USAGE_LIMIT_STATUS_FAILURE_SQL};`
  ],
  [
    'journal_items_root_turn_position',
    `CREATE INDEX IF NOT EXISTS journal_items_root_turn_position
      ON journal_items(session_id, epoch, sequence, sequence_index, ordinal, item_id) WHERE ${OPENER_TURN_ROW_SQL};`
  ],
  [
    'journal_items_outline_source',
    `CREATE INDEX IF NOT EXISTS journal_items_outline_source
      ON journal_items(session_id, epoch, sequence, sequence_index, ordinal) WHERE ${OUTLINE_SOURCE_ROW_SQL};`
  ],
  [
    'journal_items_opener_sequence',
    `CREATE INDEX IF NOT EXISTS journal_items_opener_sequence
      ON journal_items(session_id, epoch, opener_item_id, sequence) WHERE ${OPENER_TURN_ROW_SQL};`
  ]
]

const JOURNAL_EMPTY_TABLE_ITEMS_INDEXES = DEFERRED_JOURNAL_ITEMS_INDEXES.map(([, sql]) => sql).join(
  '\n'
)

// Same terms: deleting a chat finds its one tab without scanning every tab.
const AGENT_SESSION_TAB_LOOKUP_INDEX = `
CREATE INDEX IF NOT EXISTS agent_session_tabs_session ON agent_session_tabs(session_id);`

export type JournalDeferredIndexResult = {
  kind: 'deferred-index'
  more: boolean
}

const journalItemIndexesByDb = new WeakMap<
  Database.Database,
  { schemaVersion: number; names: ReadonlySet<string> }
>()

function readJournalItemIndexNames(db: Database.Database): ReadonlySet<string> {
  const schemaVersion = Number(db.pragma('schema_version', { simple: true }))
  const cached = journalItemIndexesByDb.get(db)
  if (cached && cached.schemaVersion === schemaVersion) {
    return cached.names
  }
  const rows = db.pragma("index_list('journal_items')")
  const names = new Set<string>()
  if (Array.isArray(rows)) {
    for (const row of rows) {
      if (row && typeof row === 'object' && 'name' in row && typeof row.name === 'string') {
        names.add(row.name)
      }
    }
  }
  journalItemIndexesByDb.set(db, { schemaVersion, names })
  return names
}

/** Cached check for an additive `journal_items` index; refreshes automatically when `schema_version` changes. */
export function hasJournalLookupIndex(db: Database.Database, indexName: string): boolean {
  return readJournalItemIndexNames(db).has(indexName)
}

/** Builds at most one missing deferred `journal_items` index during idle background maintenance. */
export function ensureNextDeferredJournalLookupIndex(
  db: Database.Database
): JournalDeferredIndexResult {
  const existing = readJournalItemIndexNames(db)
  const missing = DEFERRED_JOURNAL_ITEMS_INDEXES.filter(([name]) => !existing.has(name))
  if (missing.length === 0) {
    return { kind: 'deferred-index', more: false }
  }
  const [, sql] = missing[0]!
  db.exec(sql)
  journalItemIndexesByDb.delete(db)
  return { kind: 'deferred-index', more: missing.length > 1 }
}

/** Lookup indexes added without a user_version change. */
export function ensureJournalLookupIndexes(db: Database.Database): void {
  db.exec(`${JOURNAL_BASELINE_LOOKUP_INDEXES}${AGENT_SESSION_TAB_LOOKUP_INDEX}`)
  if (db.prepare('SELECT 1 FROM journal_items LIMIT 1').get() === undefined) {
    db.exec(JOURNAL_EMPTY_TABLE_ITEMS_INDEXES)
    journalItemIndexesByDb.delete(db)
  }
}
