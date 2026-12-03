import { journalForkStageEpochs } from './journal-fork-stage-state'
import { settleJournalRetirePending } from './database/journal-retire-pending'
import type Database from '../../sqlite/sync-database'
import type { JournalStoredOutputCompaction } from './journal-stored-output-compaction'
import type { JournalStoredOutputPreparedRow } from './journal-stored-output-oversized'
import type { JournalDerivedJsonCleanup } from './journal-derived-json-cleanup'

export type JournalDomainMaintenance =
  | { kind: 'domain-retired-prune'; sessionId: string; epoch: string | null; generation: number }
  | { kind: 'page-reclaim' }
  | { kind: 'compaction-state' }
  | { kind: 'compaction-complete'; now: number }
  | { kind: 'stored-output-compaction' }
  | { kind: 'stored-output-commit-prepared'; prepared: JournalStoredOutputPreparedRow }
  | { kind: 'derived-json-cleanup' }

export type JournalDomainMaintenanceResult =
  | { kind: 'domain-retired'; deleted: number; more: boolean }
  | { kind: 'page-reclaim'; more: boolean }
  | { kind: 'compaction-state'; completedAt: number | null }
  | JournalStoredOutputCompaction
  | JournalDerivedJsonCleanup

const RETIRED_PAGE_BYTES = 1024 * 1024
const PROVIDER_COMPACTION_ROWS = { name: 'journal_provider_compactions', key: 'item_id' }
// Only a ready head naming another epoch proves retirement; import shells have no epoch.
export const JOURNAL_EPOCH_TABLES: readonly {
  name: string
  key: string
  payload?: readonly string[]
}[] = [
  {
    name: 'journal_items',
    key: 'item_id',
    payload: [
      'payload_json',
      'original_stop_note_json',
      'wire_json',
      'wire_blob',
      'detail_json',
      'outline_source_json',
      'output_blob',
      'item_owner_json'
    ]
  },
  { name: 'journal_outline_cache', key: '', payload: ['outline_json'] },
  { name: 'journal_item_subagent_names', key: 'subagent_id,item_id' },
  { name: 'journal_item_tombstones', key: 'item_id' },
  { name: 'journal_removed_turns', key: 'turn_id' },
  { name: 'journal_item_aliases', key: 'provider_item_id', payload: ['echo_json'] },
  {
    name: 'journal_submission_attempts',
    key: 'message_id,attempt_sequence,attempt_index',
    payload: ['payload_json']
  },
  { name: 'journal_send_receipts', key: 'message_id', payload: ['payload_json'] },
  { name: 'journal_settlements', key: 'settlement_id' },
  PROVIDER_COMPACTION_ROWS,
  { name: 'journal_input_end_observations', key: 'source_item_key', payload: ['observation_json'] },
  {
    name: 'journal_queue_cards',
    key: 'message_id',
    payload: ['payload_json', 'item_owner_json']
  },
  { name: 'journal_queue_clear_members', key: 'message_id' },
  { name: 'journal_edit_leases', key: 'owner_id,caller_key,edit_id' },
  { name: 'journal_provider_activity', key: 'fence' },
  { name: 'journal_events', key: 'sequence', payload: ['changes_json'] }
]

export function pruneJournalDomainRetiredPage(
  db: Database.Database,
  target: { sessionId: string; epoch: string | null; generation: number }
): JournalDomainMaintenanceResult {
  const head = db
    .prepare('SELECT epoch FROM journal_chat_state WHERE session_id=?')
    .get(target.sessionId)
  if (head?.epoch === null) {
    settleJournalRetirePending(db, target.sessionId, target.generation)
    return { kind: 'domain-retired', deleted: 0, more: false }
  }
  if (head && head.epoch !== target.epoch) {
    // The change that moved the head also re-enqueued it for the next pass.
    return { kind: 'domain-retired', deleted: 0, more: false }
  }
  const held = head ? journalForkStageEpochs(db, target.sessionId) : []
  // A downgraded writer may have removed the head while leaving the compaction rows.
  const tables: typeof JOURNAL_EPOCH_TABLES = head
    ? JOURNAL_EPOCH_TABLES
    : [PROVIDER_COMPACTION_ROWS]
  const epochRanges = head
    ? [
        'AND epoch<? AND epoch NOT IN (SELECT value FROM json_each(?))',
        'AND epoch>? AND epoch NOT IN (SELECT value FROM json_each(?))'
      ]
    : ['']
  const epochBindings = head ? [target.epoch, JSON.stringify(held)] : []
  const start = performance.now()
  let deleted = 0
  let bytes = 0
  for (const { name, key, payload } of tables) {
    const columns = ['session_id', 'epoch', ...(key ? key.split(',') : [])]
    const sizes = [...columns, ...(payload ?? [])]
      .map((column) => `COALESCE(octet_length(${column}),0)`)
      .join('+')
    const remove = db.prepare(
      `DELETE FROM ${name} WHERE ${columns.map((column) => `${column}=?`).join(' AND ')}`
    )
    // Separate ranges seek past the current epoch rather than scanning its live rows.
    for (const range of epochRanges) {
      // octet_length(column) reads stored lengths without loading overflow payloads.
      const rows = db
        .prepare(`SELECT ${columns.join(',')},${sizes} AS work_bytes FROM ${name}
        WHERE session_id=? ${range}
        LIMIT ?`)
        .all(target.sessionId, ...epochBindings, 50 - deleted)
      for (const row of rows) {
        const size = Number(row.work_bytes)
        if (deleted > 0 && bytes + size > RETIRED_PAGE_BYTES) {
          return { kind: 'domain-retired', deleted, more: true }
        }
        deleted += Number(remove.run(...columns.map((column) => row[column])).changes)
        bytes += size
        // An oversized row progresses alone; it must not bring another row into its unit.
        if (deleted === 50 || bytes >= RETIRED_PAGE_BYTES || performance.now() - start >= 8) {
          return { kind: 'domain-retired', deleted, more: true }
        }
      }
    }
  }
  // A live fork stage's rows aren't prunable yet; its chat stays pending until the stage ends.
  if (held.length === 0) {
    settleJournalRetirePending(db, target.sessionId, target.generation)
  }
  return { kind: 'domain-retired', deleted, more: false }
}

// One page at a time until 4 ms: a writer waiting behind reclaim waits at most about one page's move.
const RECLAIM_PAGES_PER_STEP = 16
const RECLAIM_STEP_MS = 4

/** One step in the admitted writer transaction, with no checkpoint or alternate admission path. */
export function reclaimJournalDomainPage(db: Database.Database): JournalDomainMaintenanceResult {
  const started = performance.now()
  let free = Number(db.pragma('freelist_count', { simple: true }))
  for (
    let pages = 0;
    free > 0 &&
    pages < RECLAIM_PAGES_PER_STEP &&
    (pages === 0 || performance.now() - started < RECLAIM_STEP_MS);
    pages++
  ) {
    db.exec('PRAGMA incremental_vacuum(1)')
    free--
  }
  return { kind: 'page-reclaim', more: free > 0 }
}

export function journalDomainCompactionState(
  db: Database.Database
): JournalDomainMaintenanceResult {
  const row = db.prepare('SELECT compacted_at FROM journal_maintenance WHERE id=1').get()
  return { kind: 'compaction-state', completedAt: row ? Number(row.compacted_at) : null }
}

export function completeJournalDomainCompaction(
  db: Database.Database,
  now: number
): JournalDomainMaintenanceResult {
  db.prepare(`INSERT INTO journal_maintenance(id,compacted_at) VALUES(1,?)
    ON CONFLICT(id) DO UPDATE SET compacted_at=excluded.compacted_at`).run(now)
  return { kind: 'compaction-state', completedAt: now }
}
