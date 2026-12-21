// Durable displaced provider-conversation ownership; active chains remain authoritative in records.
// Worker-safe: never import runtime agent registries here.

import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import { decodePersistedAgentSessionProviderHandleChain } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import type Database from '../../../sqlite/sync-database'
import type { SqliteRow } from '../../../sqlite/sqlite-statement'
import type { AgentSessionStoreRowWrites } from '../../../native-chat/agent-session-journal/journal-writer-store-row-changes'
import { isProviderHandoffBoundaryIntact } from './agent-session-record-provider-switch'
import type { AgentSessionStoreMutation } from './agent-session-store-mutation'
import type { AgentSessionStoreState } from './agent-session-store-state'

export type StoredOwnedConversationRow = {
  provider: string
  nativeId: string
  sessionId: string
  accountHomeJson: string | null
}

export type OwnedConversationsDelta = {
  upsert: StoredOwnedConversationRow[]
  upsertIfAbsent: StoredOwnedConversationRow[]
  removeBySessionIds: string[]
}

const pairKey = (provider: string, nativeId: string): string => `${provider}\0${nativeId}`

export function ensureAgentSessionOwnedConversationsTable(db: Database.Database): void {
  db.exec(`CREATE TABLE IF NOT EXISTS agent_session_owned_conversations (
    provider TEXT NOT NULL,
    native_id TEXT NOT NULL,
    session_id TEXT NOT NULL,
    account_home_json TEXT,
    PRIMARY KEY (provider, native_id)
  ) WITHOUT ROWID`)
  db.exec(`CREATE INDEX IF NOT EXISTS idx_agent_session_owned_conversations_session_id
    ON agent_session_owned_conversations (session_id)`)
}

function text(row: SqliteRow, column: string): string | null {
  const value = row[column]
  return typeof value === 'string' ? value : null
}

/** Read raw rows once on open; missing table on read-only open means no retained rows. */
export function readAgentSessionOwnedConversations(
  db: Database.Database
): StoredOwnedConversationRow[] {
  if (
    !db
      .prepare(
        "SELECT 1 AS present FROM sqlite_master WHERE type = 'table' AND name = 'agent_session_owned_conversations'"
      )
      .get()
  ) {
    return []
  }
  const rows: StoredOwnedConversationRow[] = []
  for (const row of db
    .prepare(
      'SELECT provider, native_id, session_id, account_home_json FROM agent_session_owned_conversations'
    )
    .all()) {
    const provider = text(row, 'provider')
    const nativeId = text(row, 'native_id')
    const sessionId = text(row, 'session_id')
    if (provider !== null && nativeId !== null && sessionId !== null) {
      rows.push({ provider, nativeId, sessionId, accountHomeJson: text(row, 'account_home_json') })
    }
  }
  return rows
}

/** Persist the exact delta inside the record transaction and return the applied delta. */
export function writeAgentSessionOwnedConversations(
  db: Database.Database,
  delta: OwnedConversationsDelta
): OwnedConversationsDelta | undefined {
  const appliedUpsert: StoredOwnedConversationRow[] = []
  const appliedUpsertIfAbsent: StoredOwnedConversationRow[] = []
  const appliedRemove: string[] = []
  if (delta.upsert.length > 0) {
    const stmt = db.prepare(
      `INSERT INTO agent_session_owned_conversations (provider, native_id, session_id, account_home_json)
       VALUES (?, ?, ?, ?) ON CONFLICT(provider, native_id) DO UPDATE SET
       session_id = excluded.session_id, account_home_json = excluded.account_home_json`
    )
    for (const r of delta.upsert) {
      stmt.run(r.provider, r.nativeId, r.sessionId, r.accountHomeJson)
      appliedUpsert.push(r)
    }
  }
  if (delta.upsertIfAbsent.length > 0) {
    const stmt = db.prepare(
      `INSERT INTO agent_session_owned_conversations (provider, native_id, session_id, account_home_json)
       VALUES (?, ?, ?, ?) ON CONFLICT(provider, native_id) DO NOTHING`
    )
    for (const r of delta.upsertIfAbsent) {
      if (stmt.run(r.provider, r.nativeId, r.sessionId, r.accountHomeJson).changes > 0) {
        appliedUpsertIfAbsent.push(r)
      }
    }
  }
  if (delta.removeBySessionIds.length > 0) {
    const stmt = db.prepare('DELETE FROM agent_session_owned_conversations WHERE session_id = ?')
    for (const id of delta.removeBySessionIds) {
      stmt.run(id)
      appliedRemove.push(id)
    }
  }
  return appliedUpsert.length || appliedUpsertIfAbsent.length || appliedRemove.length
    ? {
        upsert: appliedUpsert,
        upsertIfAbsent: appliedUpsertIfAbsent,
        removeBySessionIds: appliedRemove
      }
    : undefined
}

/** Still-valid previousHandleChain identities from an already loaded reversible handoff. */
export function intactHandoffOwnedRows(record: AgentSessionRecord): StoredOwnedConversationRow[] {
  const handoff = record.providerHandoff
  if (!handoff?.previousHandleChain || !isProviderHandoffBoundaryIntact(record)) {
    return []
  }
  const chain = decodePersistedAgentSessionProviderHandleChain(handoff.previousHandleChain)
  if (!chain || chain.length === 0) {
    return []
  }
  const accountHomeJson = handoff.previousAccountHome
    ? JSON.stringify(handoff.previousAccountHome)
    : null
  const seen = new Set<string>()
  const rows: StoredOwnedConversationRow[] = []
  for (const { handle } of chain) {
    const key = pairKey(handle.agent, handle.nativeId)
    if (seen.has(key)) {
      continue
    }
    seen.add(key)
    rows.push({
      provider: handle.agent,
      nativeId: handle.nativeId,
      sessionId: record.sessionId,
      accountHomeJson
    })
  }
  return rows
}

/** Derive displaced ownership rows from actual changed record IDs before constructing acknowledgements. */
export function deriveOwnedConversationsDelta(
  mutation: AgentSessionStoreMutation,
  beforeState: AgentSessionStoreState,
  afterState: AgentSessionStoreState,
  writes: AgentSessionStoreRowWrites,
  value: unknown
): OwnedConversationsDelta | null {
  if (mutation.kind === 'command' && mutation.command.kind === 'forget-chat') {
    return value === true && writes.records.remove.length > 0
      ? {
          upsert: [],
          upsertIfAbsent: [],
          removeBySessionIds: [...new Set(mutation.command.sessionIds)]
        }
      : null
  }
  const upsert: StoredOwnedConversationRow[] = []
  const upsertIfAbsent: StoredOwnedConversationRow[] = []
  const seenUpsert = new Set<string>()
  const seenIfAbsent = new Set<string>()
  const addUpsert = (row: StoredOwnedConversationRow) => {
    const key = pairKey(row.provider, row.nativeId)
    if (!seenUpsert.has(key)) {
      seenUpsert.add(key)
      upsert.push(row)
    }
  }
  const addIfAbsent = (row: StoredOwnedConversationRow) => {
    const key = pairKey(row.provider, row.nativeId)
    if (!seenUpsert.has(key) && !seenIfAbsent.has(key)) {
      seenIfAbsent.add(key)
      upsertIfAbsent.push(row)
    }
  }

  if (
    mutation.kind === 'command' &&
    mutation.command.kind === 'forget-idle' &&
    value === true &&
    writes.records.remove.length > 0
  ) {
    for (const sessionId of writes.records.remove) {
      const before = beforeState.records.get(sessionId)
      if (!before) {
        continue
      }
      if (before.providerHandleChain.length > 0) {
        const accountHomeJson = JSON.stringify(before.accountHome)
        for (const { handle } of before.providerHandleChain) {
          addUpsert({
            provider: before.provider,
            nativeId: handle.nativeId,
            sessionId,
            accountHomeJson
          })
        }
      }
      for (const row of intactHandoffOwnedRows(before)) {
        addIfAbsent(row)
      }
    }
  }

  for (const [sessionId] of writes.records.upsert) {
    const before = beforeState.records.get(sessionId)
    const after = afterState.records.get(sessionId)
    if (
      !before ||
      !after ||
      (before.provider === after.provider &&
        before.providerHandleChain === after.providerHandleChain &&
        before.providerHandoff === after.providerHandoff &&
        (!before.providerHandoff ||
          before.providerContextBoundary === after.providerContextBoundary))
    ) {
      continue
    }
    const afterActive = new Set(
      after.providerHandleChain.map(({ handle }) => pairKey(after.provider, handle.nativeId))
    )
    if (
      before.providerHandleChain.length > 0 &&
      (before.provider !== after.provider ||
        before.providerHandleChain !== after.providerHandleChain)
    ) {
      let accountHomeJson: string | undefined
      for (const { handle } of before.providerHandleChain) {
        if (!afterActive.has(pairKey(before.provider, handle.nativeId))) {
          accountHomeJson ??= JSON.stringify(before.accountHome)
          addUpsert({
            provider: before.provider,
            nativeId: handle.nativeId,
            sessionId,
            accountHomeJson
          })
        }
      }
    }
    const sameIntactHandoff =
      before.providerHandoff?.previousHandleChain !== undefined &&
      after.providerHandoff?.previousHandleChain === before.providerHandoff.previousHandleChain &&
      isProviderHandoffBoundaryIntact(before) &&
      isProviderHandoffBoundaryIntact(after)
    if (before.providerHandoff?.previousHandleChain && !sameIntactHandoff) {
      const afterHandoff = new Set(
        intactHandoffOwnedRows(after).map((row) => pairKey(row.provider, row.nativeId))
      )
      for (const row of intactHandoffOwnedRows(before)) {
        const key = pairKey(row.provider, row.nativeId)
        if (!afterActive.has(key) && !afterHandoff.has(key)) {
          addIfAbsent(row)
        }
      }
    }
  }

  return upsert.length || upsertIfAbsent.length
    ? { upsert, upsertIfAbsent, removeBySessionIds: [] }
    : null
}
