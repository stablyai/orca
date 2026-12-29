import { applyChatMove } from '../forks/journal-chat-move'
import { movedRecord } from '../../../runtime/agent-session/records/agent-session-move'
import { journalForkAttachmentHeld, journalForkStageHeld } from '../forks/journal-fork-stage-state'
import { journalChatBusy } from '../maintenance/journal-forgotten-chats'
import { clearSuccessor } from '../../../runtime/agent-session/records/agent-session-sender-identity-revision'
import { pruneJournalWriterOperations } from './journal-writer-operation-expiry'
import { copyAgentSessionStoreCache } from '../../../runtime/agent-session/records/agent-session-store-cache'
import { journalDomainPublicCursor } from '../context-epochs/journal-domain-context-replacement'
import {
  loadAgentSessionStoreTabs,
  loadAgentSessionStoreRecordRow
} from '../../../runtime/agent-session/records/agent-session-record-rows'
import type Database from '../../../sqlite/sync-database'
import { agentSessionTabIndexMayHold } from '../../../runtime/agent-session/records/agent-session-tab-index-holds'
import { encodeAgentSessionRecord } from '#shared/agent-session/lifecycle/records/agent-session-record-stored-form'
import {
  applyAgentSessionStoreMutation,
  agentSessionStoreMutationKeys,
  type AgentSessionStoreMutation
} from '../../../runtime/agent-session/records/agent-session-store-mutation'
import {
  agentSessionStoreRowChanges,
  type AgentSessionStoreRowWrites
} from './journal-writer-store-row-changes'
import type { AgentSessionStoreState } from '../../../runtime/agent-session/records/agent-session-store-state'
import { isReadableAgentSessionStoreOperation } from '../../../runtime/agent-session/records/agent-session-store-row-rules'
import { JournalSqlScope } from '../chat-reads/journal-sql-scope'
import { JournalSqlStatusContext } from '../status/journal-sql-status-context'
import { readJournalSqlUsageLimitStopWithdrawal } from '../continuation/journal-sql-signed-out-continue'
import {
  attributeAgentSessionRuntimeRecord,
  type AgentSessionRuntimeFacts
} from '../../../runtime/agent-session/records/agent-session-runtime-attribution'
import { canSaveAgentSessionPastConversations } from '../../../runtime/agent-session/records/agent-session-past-conversation-rows'
import { retainAgentSessionPastConversations } from '../../../runtime/agent-session/records/agent-session-past-conversations'

export function emptyJournalWriterStoreRows(): AgentSessionStoreRowWrites {
  return {
    records: { upsert: [], remove: [] },
    pastConversations: [],
    operations: { upsert: [], remove: [] },
    retiredClaimKeys: null,
    sessionTabs: null
  }
}

/** No row draft survives this source group; SQLite owns composition and rollback. */
export function resolveJournalWriterStoreMutation(
  db: Database.Database,
  mutation: AgentSessionStoreMutation,
  at: number | undefined,
  planMode?: 'default' | 'plan',
  runtime?: AgentSessionRuntimeFacts
): {
  writes: AgentSessionStoreRowWrites
  acknowledged: AgentSessionStoreRowWrites
  value: unknown
  changed: boolean
} {
  if (
    mutation.kind === 'command' &&
    mutation.command.kind === 'found' &&
    journalForkStageHeld(db, mutation.command.request.sessionId)
  ) {
    throw new Error('fork stage owns this child founding')
  }
  if (mutation.kind === 'command' && mutation.command.kind === 'chat-move') {
    const writes = emptyJournalWriterStoreRows()
    const value = applyChatMove(db, mutation.command.move, writes)
    return {
      writes,
      acknowledged: writes,
      value,
      changed: !!writes.move || mutation.command.move.action === 'cancel'
    }
  }
  const state: AgentSessionStoreState = {
    records: new Map(),
    operations: new Map(),
    unreadableRecords: new Map(),
    retiredClaimKeys: [],
    sessionTabs: null
  }
  const touched = emptyJournalWriterStoreRows()
  const identity = agentSessionStoreMutationKeys(mutation)
  // Main's word that a forgotten chat holds no tab is checked here; any doubt loads the index.
  if (
    identity.tabs ||
    (mutation.kind === 'command' &&
      mutation.command.kind === 'forget-idle' &&
      agentSessionTabIndexMayHold(db, mutation.command.sessionId))
  ) {
    state.sessionTabs = loadAgentSessionStoreTabs(db)
  }
  const recordIds = [
    ...identity.recordIds,
    ...(state.sessionTabs === null ? (identity.legacyRecordIds ?? []) : [])
  ]
  const extraPredicates: string[] = []
  if (identity.adoptedNativeId !== undefined) {
    extraPredicates.push('adopted_native_id = ?')
  }
  if (identity.missingPermission) {
    extraPredicates.push(`CASE WHEN json_valid(record_json)
      THEN json_type(record_json,'$.permissionMode') IS NULL ELSE 0 END`)
  }
  for (const row of db
    .prepare(`SELECT session_id,record_json FROM agent_session_records
      WHERE session_id IN (SELECT value FROM json_each(?))
        ${extraPredicates.map((predicate) => `OR (${predicate})`).join(' ')} ORDER BY rowid`)
    .all(
      JSON.stringify(recordIds),
      ...(identity.adoptedNativeId !== undefined ? [identity.adoptedNativeId] : [])
    )) {
    loadAgentSessionStoreRecordRow(state, String(row.session_id), String(row.record_json), false)
  }
  const loadRecord = (id: string) => {
    const row = db
      .prepare('SELECT record_json FROM agent_session_records WHERE session_id=?')
      .get(id)
    if (!row) {
      return
    }
    loadAgentSessionStoreRecordRow(state, id, String(row.record_json), false)
  }
  if (mutation.kind === 'command' && mutation.command.kind === 'forget-idle') {
    // Read only: a surviving /clear continuation keeps the chat it came from.
    const successor = clearSuccessor(state.records.get(mutation.command.sessionId))
    if (successor !== null) {
      loadRecord(successor)
    }
  }
  loadChatDeletionRecords(state, mutation, loadRecord)
  if (identity.pruneAt !== undefined) {
    touched.operations.remove.push(...pruneJournalWriterOperations(db, identity.pruneAt))
  }
  const operationKeys =
    identity.allCallers && identity.operationId !== undefined
      ? db
          .prepare('SELECT operation_key FROM agent_session_operations WHERE operation_id=?')
          .all(identity.operationId)
          .map((row) => String(row.operation_key))
      : []
  if (identity.operationKey && !operationKeys.includes(identity.operationKey)) {
    operationKeys.push(identity.operationKey)
  }
  for (const key of operationKeys) {
    const row = db
      .prepare('SELECT row_json FROM agent_session_operations WHERE operation_key=?')
      .get(key)
    if (!row) {
      continue
    }
    const saved: unknown = JSON.parse(String(row.row_json))
    if (!isReadableAgentSessionStoreOperation(key, saved)) {
      throw new Error('agent_session_store_operation_unreadable')
    }
    state.operations.set(key, saved)
    if (
      mutation.kind === 'command' &&
      (mutation.command.kind === 'reserve' || mutation.command.kind === 'found') &&
      saved.outcome.status === 'succeeded' &&
      !identity.recordIds.includes(saved.outcome.sessionId)
    ) {
      identity.recordIds.push(saved.outcome.sessionId)
      loadRecord(saved.outcome.sessionId)
    }
  }
  const draft = copyAgentSessionStoreCache(state)
  const action = mutation.kind === 'operation' ? mutation.record : undefined
  const head =
    mutation.kind === 'rewind-complete' ||
    (action?.action.kind === 'stop-continue' && action.action.enabled)
      ? db
          .prepare(
            'SELECT epoch,last_sequence FROM journal_chat_state WHERE session_id=? AND epoch IS NOT NULL'
          )
          .get(mutation.kind === 'rewind-complete' ? mutation.sessionId : (action?.sessionId ?? ''))
      : undefined
  const continueCut =
    head && (action || mutation.kind === 'rewind-complete')
      ? readJournalSqlUsageLimitStopWithdrawal(
          new JournalSqlStatusContext(
            new JournalSqlScope(
              db,
              mutation.kind === 'rewind-complete' ? mutation.sessionId : (action?.sessionId ?? ''),
              String(head.epoch)
            )
          )
        )
      : undefined
  const sleepingWithPendingInput =
    mutation.kind === 'record' &&
    mutation.command.kind === 'sleep' &&
    !!db
      .prepare(`SELECT 1 FROM journal_submission_attempts AS input
    JOIN journal_chat_state AS chat ON chat.session_id=input.session_id AND chat.epoch=input.epoch
    WHERE input.session_id=? AND input.current=1 AND input.dispatch_state='pending' LIMIT 1`)
      .get(mutation.sessionId)
  const forgetRefused =
    mutation.kind === 'command' &&
    ((mutation.command.kind === 'forget-idle' &&
      journalChatBusy(db, mutation.command.sessionId, mutation.command.idleBefore)) ||
      (mutation.command.kind === 'forget-chat' &&
        // Only a fork reading it holds a stopped chat; its queued text goes with it.
        mutation.command.sessionIds.some(
          (sessionId) =>
            journalForkStageHeld(db, sessionId) || journalForkAttachmentHeld(db, sessionId)
        )))
  let value = sleepingWithPendingInput
    ? null
    : forgetRefused
      ? false
      : applyAgentSessionStoreMutation(draft, mutation, at, {
          planMode,
          continueCut,
          cursor:
            mutation.kind === 'rewind-complete' && head
              ? journalDomainPublicCursor(
                  db,
                  { sessionId: mutation.sessionId, epoch: String(head.epoch) },
                  Number(head.last_sequence)
                )
              : undefined
        })
  if (mutation.kind === 'command' && mutation.command.kind === 'forget-chat' && !value) {
    // A refused delete must never publish the temporarily decoded moved records as writable.
    for (const id of state.unreadableRecords.keys()) {
      state.records.delete(id)
      draft.records.delete(id)
    }
  }
  let arrayReplacements: Map<unknown, unknown> | null = null
  const savesPast = canSaveAgentSessionPastConversations(db)
  for (const [id, after] of draft.records) {
    const before = state.records.get(id)
    let next = savesPast ? retainAgentSessionPastConversations(before, after) : after
    if (runtime) {
      next = attributeAgentSessionRuntimeRecord(before, next, runtime.ends, runtime.incarnation)
    }
    if (next === after) {
      continue
    }
    draft.records.set(id, next)
    if (value instanceof Map && value.get(id) === after) {
      value.set(id, next)
    }
    if (Array.isArray(value)) {
      arrayReplacements ??= new Map()
      arrayReplacements.set(after, next)
    }
    if (value === after) {
      value = next
    } else if (value && typeof value === 'object' && 'record' in value && value.record === after) {
      value = { ...value, record: next }
    }
  }
  if (arrayReplacements && Array.isArray(value)) {
    value = value.map((entry) => arrayReplacements.get(entry) ?? entry)
  }
  const changed = agentSessionStoreRowChanges(state, draft)
  const writes = changed ?? emptyJournalWriterStoreRows()
  const acknowledged = {
    ...writes,
    records: { upsert: [...writes.records.upsert], remove: [...writes.records.remove] },
    operations: {
      upsert: [...writes.operations.upsert],
      remove: [...writes.operations.remove, ...touched.operations.remove].filter(
        (key) => !writes.operations.upsert.some(([id]) => id === key)
      )
    }
  }
  const acknowledgedRecordIds = new Set(acknowledged.records.upsert.map(([key]) => key))
  for (const id of identity.recordIds) {
    if (acknowledgedRecordIds.has(id)) {
      continue
    }
    const record = draft.records.get(id)
    if (record) {
      acknowledged.records.upsert.push([id, JSON.stringify(encodeAgentSessionRecord(record))])
      acknowledgedRecordIds.add(id)
    } else if (!draft.unreadableRecords.has(id)) {
      acknowledged.records.remove.push(id)
    }
  }
  for (const key of operationKeys) {
    if (acknowledged.operations.upsert.some(([id]) => id === key)) {
      continue
    }
    const row = draft.operations.get(key)
    if (row) {
      acknowledged.operations.upsert.push([key, JSON.stringify(row)])
    } else {
      acknowledged.operations.remove.push(key)
    }
  }
  return {
    writes,
    acknowledged,
    value,
    changed: changed !== null || touched.operations.remove.length > 0
  }
}

function loadChatDeletionRecords(
  state: AgentSessionStoreState,
  mutation: AgentSessionStoreMutation,
  loadRecord: (id: string) => void
) {
  if (mutation.kind === 'command' && mutation.command.kind === 'forget-chat') {
    for (const sessionId of mutation.command.sessionIds) {
      const held = state.unreadableRecords.get(sessionId)
      const moved = held && movedRecord(sessionId, held.raw)
      if (moved) {
        state.records.set(sessionId, moved)
      }
      const successor = clearSuccessor(state.records.get(sessionId))
      if (successor !== null && !mutation.command.sessionIds.includes(successor)) {
        loadRecord(successor)
      }
    }
  }
}
