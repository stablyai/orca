import { agentSessionConversationView } from '../../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import { agentSessionLeaseMayBeHeld } from '../../../../shared/agent-session/lifecycle/leases/agent-session-lease-adjudication'
// Load session/ledger rows once and persist only changed rows inside the journal transaction.
// Unreadable records remain present and immutable; every mutation of their ids is refused.

import {
  AGENT_SESSION_RECORD_SCHEMA_VERSION,
  isPersistedAgentSessionRecord,
  isPersistedAgentSessionObservationRecord,
  type AgentSessionLease
} from '../../../../shared/agent-session/lifecycle/agent-session-record'
import { decodePersistedAgentSessionRecord } from '../../../../shared/agent-session/lifecycle/records/agent-session-record-stored-form'
import type Database from '../../../sqlite/sync-database'
import type { SqliteRow } from '../../../sqlite/sqlite-statement'
import type {
  AgentSessionStoreState,
  LoadedAgentSessionStoreState
} from './agent-session-store-state'
import { addClearPredecessor } from './agent-session-record-lineage'
import { clearSuccessor } from './agent-session-sender-identity-revision'
import type { AgentSessionStoreRowWrites } from '../../../native-chat/agent-session-journal/journal-writer-store-row-changes'
import { agentSessionRefusalError } from '../../../../shared/agent-session/failures/agent-session-wire-refusals'
import {
  isReadableAgentSessionStoreOperation,
  isReadableAgentSessionStoreRecord,
  isReadableAgentSessionStoreTab,
  isReadableRetiredAgentSessionClaimKey
} from './agent-session-store-row-rules'
import { agentSessionTabTableFromStored } from './agent-session-tab-table'
import {
  readAgentSessionBackgroundMeta,
  writeAgentSessionBackgroundMeta
} from './agent-session-background-meta'

/** Never-recorded differs from recorded-empty; legacy fallback cannot infer this from row count (#17439). */
export const AGENT_SESSION_TABS_RECORDED = 'session_tabs_recorded'

/** Drop retired lease fields during load so later writes cannot carry them forward. */
type RetiredAgentSessionLeaseFields = {
  processlessAt?: unknown
  settlementRetryRequired?: unknown
  settlementRetryId?: unknown
  journalCheckpoint?: unknown
}

export function withoutRetiredLeaseLatches(lease: AgentSessionLease): AgentSessionLease {
  const {
    processlessAt: _processlessAt,
    settlementRetryRequired: _settlementRetryRequired,
    settlementRetryId: _settlementRetryId,
    journalCheckpoint: _journalCheckpoint,
    ...current
  }: AgentSessionLease & RetiredAgentSessionLeaseFields = lease
  return current
}

function text(row: SqliteRow, column: string): string | null {
  const value = row[column]
  return typeof value === 'string' ? value : null
}

function parseJson(json: string | null): { ok: true; value: unknown } | { ok: false } {
  if (json === null) {
    return { ok: false }
  }
  try {
    return { ok: true, value: JSON.parse(json) }
  } catch {
    return { ok: false }
  }
}

function unreadableRecordReason(value: unknown): string {
  if (isPersistedAgentSessionRecord(value)) {
    return 'record_key_session_id_mismatch'
  }
  const schemaVersion =
    typeof value === 'object' && value !== null && 'schemaVersion' in value
      ? value.schemaVersion
      : undefined
  return schemaVersion === AGENT_SESSION_RECORD_SCHEMA_VERSION
    ? 'current_shape_invalid'
    : 'unsupported_schema'
}

export function loadAgentSessionStoreRecordRow(
  state: AgentSessionStoreState,
  sessionId: string,
  json: string | null,
  unreconciled: boolean
): void {
  const parsed = parseJson(json)
  const value = parsed.ok ? parsed.value : json
  if (parsed.ok && isReadableAgentSessionStoreRecord(sessionId, value)) {
    const { record } = decodePersistedAgentSessionRecord(value)
    const lease = withoutRetiredLeaseLatches(record.lease)
    // The same leases installation marks, so a retried installation agrees with this view.
    state.records.set(sessionId, {
      ...record,
      lease:
        unreconciled && agentSessionLeaseMayBeHeld(lease) ? { ...lease, unreconciled: true } : lease
    })
    return
  }
  const decoded =
    isPersistedAgentSessionObservationRecord(value) && value.sessionId === sessionId
      ? decodePersistedAgentSessionRecord(structuredClone(value)).record
      : undefined
  const conversation = decoded
    ? agentSessionConversationView({
        ...decoded,
        lease: { ...decoded.lease, unreconciled: true }
      })
    : undefined
  state.unreadableRecords.set(sessionId, {
    reason: unreadableRecordReason(value),
    raw: value,
    ...(conversation ? { conversation: Object.freeze(conversation) } : {})
  })
}

/** Observers read writer state; read-only or failed installations conservatively invalidate authority.
 * Unreadable operation/key/tab rows are skipped; unreadable records are set aside intact. */
export function loadAgentSessionStoreRows(
  db: Database.Database,
  unreconciled = false
): LoadedAgentSessionStoreState {
  const state: LoadedAgentSessionStoreState = {
    records: new Map(),
    operations: new Map(),
    retiredClaimKeys: [],
    unreadableRecords: new Map(),
    clearPredecessors: new Map(),
    sessionTabs: null
  }
  // Read-only newer databases may lack tables; report no chats without creating them.
  if (
    !db
      .prepare("SELECT 1 AS present FROM sqlite_master WHERE type = 'table' AND name = ?")
      .get('agent_session_records')
  ) {
    return state
  }
  const unreadableEdges = new Map<string, string>()
  for (const row of db
    .prepare('SELECT session_id, record_json FROM agent_session_records ORDER BY rowid')
    .all()) {
    const sessionId = text(row, 'session_id')
    if (sessionId === null) {
      continue
    }
    loadAgentSessionStoreRecordRow(state, sessionId, text(row, 'record_json'), unreconciled)
    addClearPredecessor(
      state.clearPredecessors,
      sessionId,
      clearSuccessor(state.records.get(sessionId))
    )
    const unreadableSuccessor = clearSuccessor(state.unreadableRecords.get(sessionId)?.conversation)
    if (unreadableSuccessor !== null) {
      unreadableEdges.set(sessionId, unreadableSuccessor)
    }
  }
  for (const [sessionId, successor] of unreadableEdges) {
    addClearPredecessor(state.clearPredecessors, sessionId, successor)
  }
  for (const row of db
    .prepare('SELECT operation_key, row_json FROM agent_session_operations ORDER BY rowid')
    .all()) {
    const key = text(row, 'operation_key')
    const parsed = parseJson(text(row, 'row_json'))
    if (key !== null && parsed.ok && isReadableAgentSessionStoreOperation(key, parsed.value)) {
      state.operations.set(key, parsed.value)
    }
  }
  for (const row of db
    .prepare(
      'SELECT key_id AS keyId, retired_at AS retiredAt FROM agent_session_retired_claim_keys ORDER BY rowid'
    )
    .all()) {
    const entry = { keyId: row.keyId, retiredAt: Number(row.retiredAt) }
    if (isReadableRetiredAgentSessionClaimKey(entry)) {
      state.retiredClaimKeys.push(entry)
    }
  }
  state.sessionTabs = loadAgentSessionStoreTabs(db)
  return state
}

/** Installation invalidates prior authority without normalizing untouched saved records. A lease
 *  nothing can hold stays as saved: restart adjudication would free it unchanged, and every older
 *  build marks all leases itself when it opens. */
export function installAgentSessionStoreRows(db: Database.Database): LoadedAgentSessionStoreState {
  const state = loadAgentSessionStoreRows(db)
  const mark = db.prepare(`UPDATE agent_session_records
    SET record_json=json_set(record_json,'$.lease.unreconciled',json('true')) WHERE session_id=?`)
  for (const [id, record] of state.records) {
    if (!record.lease.unreconciled && agentSessionLeaseMayBeHeld(record.lease)) {
      mark.run(id)
      state.records.set(id, { ...record, lease: { ...record.lease, unreconciled: true } })
    }
  }
  return state
}

export function loadAgentSessionStoreTabs(
  db: Database.Database
): AgentSessionStoreState['sessionTabs'] {
  const recorded = db
    .prepare('SELECT 1 AS present FROM agent_session_store_meta WHERE key = ?')
    .get(AGENT_SESSION_TABS_RECORDED)
  const table = agentSessionTabTableFromStored([], readAgentSessionBackgroundMeta(db))
  for (const row of db
    .prepare(
      'SELECT tab_id AS tabId, session_id AS sessionId FROM agent_session_tabs ORDER BY position'
    )
    .all()) {
    const entry = { tabId: row.tabId, sessionId: row.sessionId }
    if (
      isReadableAgentSessionStoreTab(entry) &&
      table.sessionIdFor(entry.tabId) === undefined &&
      table.tabIdFor(entry.sessionId) === undefined
    ) {
      table.show(entry.sessionId, entry.tabId)
    }
  }
  if (recorded) {
    return table
  }
  return null
}

function writeTabIndex(
  db: Database.Database,
  index: NonNullable<AgentSessionStoreRowWrites['sessionTabs']>
): void {
  const saved = new Map(
    db
      .prepare('SELECT tab_id,session_id,position FROM agent_session_tabs')
      .all()
      .map(
        (row) =>
          [
            String(row.tab_id),
            { sessionId: String(row.session_id), position: Number(row.position) }
          ] as const
      )
  )
  const nextIds = new Set(index.tabs.map((tab) => tab.tabId))
  for (const tabId of saved.keys()) {
    if (!nextIds.has(tabId)) {
      db.prepare('DELETE FROM agent_session_tabs WHERE tab_id=?').run(tabId)
    }
  }
  let tail = -1
  for (const row of saved.values()) {
    tail = Math.max(tail, row.position)
  }
  let previous = -1
  const upsert = db.prepare(`INSERT INTO agent_session_tabs (tab_id,session_id,position)
    VALUES (?,?,?) ON CONFLICT(tab_id) DO UPDATE
    SET session_id=excluded.session_id,position=excluded.position`)
  for (const { tabId, sessionId } of index.tabs) {
    const row = saved.get(tabId)
    if (row?.sessionId === sessionId && row.position > previous) {
      previous = row.position
    } else {
      previous = ++tail
      upsert.run(tabId, sessionId, previous)
    }
  }
  if (index.recorded) {
    db.prepare('INSERT OR REPLACE INTO agent_session_store_meta (key, value) VALUES (?, ?)').run(
      AGENT_SESSION_TABS_RECORDED,
      '1'
    )
  } else {
    db.prepare('DELETE FROM agent_session_store_meta WHERE key = ?').run(
      AGENT_SESSION_TABS_RECORDED
    )
  }
  writeAgentSessionBackgroundMeta(db, index)
}

// TEMPORARY: ledger co-write preserves cross-family identity until every mutation uses receipts.
export function insertAgentSessionOperationRowsIfAbsent(
  db: Database.Database,
  rows: AgentSessionStoreRowWrites['operations']['upsert']
): void {
  const insert = db.prepare(
    'INSERT INTO agent_session_operations (operation_key, row_json) VALUES (?, ?) ON CONFLICT(operation_key) DO NOTHING'
  )
  for (const [key, json] of rows) {
    if (insert.run(key, json).changes === 0) {
      throw agentSessionRefusalError('agent_session_operation_unknown', {
        reason: 'outcomeUnknown'
      })
    }
  }
}

/** Exactly the rows a transaction changed. The caller holds the journal transaction. */
export function writeAgentSessionStoreRows(
  db: Database.Database,
  writes: AgentSessionStoreRowWrites
): void {
  const upsertRecord = db.prepare(
    'INSERT INTO agent_session_records (session_id, record_json) VALUES (?, ?) ON CONFLICT(session_id) DO UPDATE SET record_json = excluded.record_json'
  )
  for (const [sessionId, json] of writes.records.upsert) {
    upsertRecord.run(sessionId, json)
  }
  for (const sessionId of writes.records.remove) {
    db.prepare('DELETE FROM agent_session_records WHERE session_id = ?').run(sessionId)
  }
  const upsertOperation = db.prepare(
    'INSERT INTO agent_session_operations (operation_key, row_json) VALUES (?, ?) ON CONFLICT(operation_key) DO UPDATE SET row_json = excluded.row_json'
  )
  for (const [key, json] of writes.operations.upsert) {
    upsertOperation.run(key, json)
  }
  for (const key of writes.operations.remove) {
    db.prepare('DELETE FROM agent_session_operations WHERE operation_key = ?').run(key)
  }
  if (writes.retiredClaimKeys) {
    db.prepare('DELETE FROM agent_session_retired_claim_keys').run()
    const insert = db.prepare(
      'INSERT INTO agent_session_retired_claim_keys (key_id, retired_at) VALUES (?, ?)'
    )
    for (const { keyId, retiredAt } of writes.retiredClaimKeys) {
      insert.run(keyId, retiredAt)
    }
  }
  if (writes.sessionTabs) {
    writeTabIndex(db, writes.sessionTabs)
  }
}
