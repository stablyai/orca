import { agentSessionConversationView } from '../../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import { agentSessionLeaseMayBeHeld } from '../../../../shared/agent-session/lifecycle/leases/agent-session-lease-adjudication'

import {
  AGENT_SESSION_RECORD_SCHEMA_VERSION,
  isPersistedAgentSessionRecord,
  isPersistedAgentSessionObservationRecord,
  type AgentSessionLease
} from '../../../../shared/agent-session/lifecycle/agent-session-record'
import { decodePersistedAgentSessionRecord } from '../../../../shared/agent-session/lifecycle/records/agent-session-record-stored-form'
import type { SqliteRow } from '../../../sqlite/sqlite-statement'
import { collectClearPredecessors } from './agent-session-record-lineage'
import type {
  AgentSessionStoreState,
  LoadedAgentSessionStoreState
} from './agent-session-store-state'
import {
  isReadableAgentSessionStoreOperation,
  isReadableAgentSessionStoreRecord,
  isReadableAgentSessionStoreTab,
  isReadableRetiredAgentSessionClaimKey
} from './agent-session-store-row-rules'
import {
  agentSessionTabTableFromStored,
  type StoredAgentSessionBackground
} from './agent-session-tab-table'

export type AgentSessionStoreRows = {
  records: Record<string, unknown>[]
  operations: Record<string, unknown>[]
  retired: SqliteRow[]
}

export type JournalRecordSnapshot = AgentSessionStoreRows & {
  tabs: SqliteRow[]
  tabsRecorded: boolean
  background: string | null
  backgroundBackfilled: boolean
}

function textColumn(row: Record<string, unknown>, column: string): string | null {
  const value = row[column]
  return typeof value === 'string' ? value : null
}

function parseRowJson(json: unknown): { ok: true; value: unknown } | { ok: false } {
  // Native snapshots wrap a JSON value already decoded by the IPC parser.
  if (Array.isArray(json)) {
    return { ok: true, value: json[0] }
  }
  if (typeof json !== 'string') {
    return { ok: false }
  }
  try {
    return { ok: true, value: JSON.parse(json) }
  } catch {
    return { ok: false }
  }
}

export function parseAgentSessionBackgroundIds(value: unknown): string[] {
  try {
    const ids: unknown = typeof value === 'string' ? JSON.parse(value) : []
    return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string') : []
  } catch {
    // An unreadable list only costs those chats their open state: their mail waits.
    return []
  }
}

/** Drop retired lease fields during load so later writes cannot carry them forward. */
type RetiredAgentSessionLeaseFields = {
  processlessAt?: unknown
  settlementRetryRequired?: unknown
  settlementRetryId?: unknown
  journalCheckpoint?: unknown
}

function withoutRetiredLeaseLatches(lease: AgentSessionLease): AgentSessionLease {
  const {
    processlessAt: _processlessAt,
    settlementRetryRequired: _settlementRetryRequired,
    settlementRetryId: _settlementRetryId,
    journalCheckpoint: _journalCheckpoint,
    ...current
  }: AgentSessionLease & RetiredAgentSessionLeaseFields = lease
  return current
}

export function loadAgentSessionStoreRecordRow(
  state: AgentSessionStoreState,
  sessionId: string,
  json: unknown,
  unreconciled: boolean
): void {
  const parsed = parseRowJson(json)
  const value = parsed.ok ? parsed.value : typeof json === 'string' ? json : null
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

export function projectAgentSessionStoreRows(
  snapshot: AgentSessionStoreRows,
  unreconciled: boolean
): LoadedAgentSessionStoreState {
  const state: AgentSessionStoreState = {
    records: new Map(),
    operations: new Map(),
    retiredClaimKeys: [],
    unreadableRecords: new Map(),
    sessionTabs: null
  }
  const clearPredecessors = collectClearPredecessors()
  for (const row of snapshot.records) {
    const sessionId = textColumn(row, 'session_id')
    if (sessionId === null) {
      continue
    }
    loadAgentSessionStoreRecordRow(state, sessionId, row.record_json, unreconciled)
    clearPredecessors.add(state, sessionId)
  }
  for (const row of snapshot.operations) {
    const key = textColumn(row, 'operation_key')
    const parsed = parseRowJson(row.row_json)
    if (key !== null && parsed.ok && isReadableAgentSessionStoreOperation(key, parsed.value)) {
      state.operations.set(key, parsed.value)
    }
  }
  for (const row of snapshot.retired) {
    const entry = { keyId: row.keyId, retiredAt: Number(row.retiredAt) }
    if (isReadableRetiredAgentSessionClaimKey(entry)) {
      state.retiredClaimKeys.push(entry)
    }
  }
  return { ...state, clearPredecessors: clearPredecessors.finish() }
}

export function projectAgentSessionStoreTabs(
  rows: SqliteRow[],
  recorded: boolean,
  background: StoredAgentSessionBackground
): AgentSessionStoreState['sessionTabs'] {
  const table = agentSessionTabTableFromStored([], background)
  for (const row of rows) {
    const entry = { tabId: row.tabId, sessionId: row.sessionId }
    if (
      isReadableAgentSessionStoreTab(entry) &&
      table.sessionIdFor(entry.tabId) === undefined &&
      table.tabIdFor(entry.sessionId) === undefined
    ) {
      table.show(entry.sessionId, entry.tabId)
    }
  }
  return recorded ? table : null
}

export function restoreJournalRecordTabs(
  stored: Omit<LoadedAgentSessionStoreState, 'sessionTabs'> & {
    sessionTabs: [tabId: string, sessionId: string][] | null
    backgroundSessions: StoredAgentSessionBackground | null
  }
): LoadedAgentSessionStoreState {
  const { backgroundSessions, sessionTabs, ...records } = stored
  return {
    ...records,
    sessionTabs: sessionTabs && agentSessionTabTableFromStored(sessionTabs, backgroundSessions)
  }
}

export function projectJournalRecordSnapshot(
  snapshot: JournalRecordSnapshot,
  unreconciled: boolean
): LoadedAgentSessionStoreState {
  const state = projectAgentSessionStoreRows(snapshot, unreconciled)
  state.sessionTabs = projectAgentSessionStoreTabs(snapshot.tabs, snapshot.tabsRecorded, {
    ids: parseAgentSessionBackgroundIds(snapshot.background),
    backfilled: snapshot.backgroundBackfilled
  })
  return state
}
