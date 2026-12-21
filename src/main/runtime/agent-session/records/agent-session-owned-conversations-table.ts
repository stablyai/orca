// Durable displaced provider-conversation ownership; active chains remain authoritative in records.
// Worker-safe: never import runtime agent registries here.

import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type Database from '../../../sqlite/sync-database'
import type { AgentSessionStoreRowWrites } from '../../../native-chat/agent-session-journal/journal-writer-store-row-changes'
import {
  intactHandoffOwnedRows,
  ownedConversationKey,
  type StoredOwnedConversationRow
} from './agent-session-owned-conversation-rows'
import type { AgentSessionStoreMutation } from './agent-session-store-mutation'
import type { AgentSessionStoreState } from './agent-session-store-state'

export type OwnedConversationsDelta = {
  upsert: StoredOwnedConversationRow[]
  /** Handoff identities: replace only an owner with no record and no tombstone. */
  upsertOverAbsent: StoredOwnedConversationRow[]
  removeBySessionIds: string[]
}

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

export const TABLE_PRESENT =
  "SELECT 1 AS present FROM sqlite_master WHERE type = 'table' AND name = ?"

/** Read raw rows once on open; a read-only open of an older build's database retains none. */
export function ownedConversationRows(db: Database.Database): StoredOwnedConversationRow[] {
  const present = db.prepare(TABLE_PRESENT).get('agent_session_owned_conversations')
  const select =
    'SELECT provider, native_id, session_id, account_home_json AS home FROM agent_session_owned_conversations'
  return (present ? db.prepare(select).all() : []).map((row) => ({
    provider: String(row.provider),
    nativeId: String(row.native_id),
    sessionId: String(row.session_id),
    accountHomeJson: typeof row.home === 'string' ? row.home : null
  }))
}

const UPSERT = `INSERT INTO agent_session_owned_conversations AS o (provider, native_id, session_id, account_home_json)
  VALUES (?, ?, ?, ?) ON CONFLICT(provider, native_id) DO UPDATE SET
  session_id = excluded.session_id, account_home_json = excluded.account_home_json`

// Unreadable records still have a row; unreadable tombstones are skipped as their readers skip them.
const OVER_ABSENT = `${UPSERT}
  WHERE NOT EXISTS (SELECT 1 FROM agent_session_records r WHERE r.session_id = o.session_id)
  AND NOT EXISTS (SELECT 1 FROM agent_session_store_meta m,
    json_each(CASE WHEN json_valid(m.value) THEN m.value ELSE '{}' END, '$.sessionIds') s
    WHERE m.key >= 'chat.deleted:' AND m.key < 'chat.deleted;' AND s.value = o.session_id)`

/** Persist the delta inside the record transaction and return what actually changed. */
export function writeAgentSessionOwnedConversations(
  db: Database.Database,
  delta: OwnedConversationsDelta
): OwnedConversationsDelta {
  const run = (sql: string, rows: readonly StoredOwnedConversationRow[]) => {
    const stmt = rows.length > 0 ? db.prepare(sql) : null
    return rows.filter(
      (r) => stmt!.run(r.provider, r.nativeId, r.sessionId, r.accountHomeJson).changes > 0
    )
  }
  run(UPSERT, delta.upsert)
  const upsertOverAbsent = run(OVER_ABSENT, delta.upsertOverAbsent)
  if (delta.removeBySessionIds.length > 0) {
    const stmt = db.prepare('DELETE FROM agent_session_owned_conversations WHERE session_id = ?')
    delta.removeBySessionIds.forEach((id) => stmt.run(id))
  }
  return { ...delta, upsertOverAbsent }
}

const unchanged = (before: AgentSessionRecord, after: AgentSessionRecord) =>
  before.provider === after.provider &&
  before.providerHandleChain === after.providerHandleChain &&
  before.providerHandoff === after.providerHandoff &&
  (!before.providerHandoff || before.providerContextBoundary === after.providerContextBoundary)

type LostRows = Map<string, { row: StoredOwnedConversationRow; overAbsent: boolean }>

// A direct chain loss outranks a handoff identity for the same key.
function lose(lost: LostRows | null, row: StoredOwnedConversationRow, overAbsent: boolean) {
  const rows: LostRows = lost ?? new Map()
  const key = ownedConversationKey(row.provider, row.nativeId)
  if (!overAbsent || !rows.has(key)) {
    rows.set(key, { row, overAbsent })
  }
  return rows
}

/** Identities a committed record change loses, derived from actually changed record IDs. */
export function deriveOwnedConversationsDelta(
  mutation: AgentSessionStoreMutation,
  beforeState: AgentSessionStoreState,
  afterState: AgentSessionStoreState,
  writes: AgentSessionStoreRowWrites,
  value: unknown
): OwnedConversationsDelta | null {
  const command = mutation.kind === 'command' ? mutation.command : null
  if (command?.kind === 'forget-chat') {
    return value === true && writes.records.remove.length > 0
      ? { upsert: [], upsertOverAbsent: [], removeBySessionIds: [...new Set(command.sessionIds)] }
      : null
  }
  let lost: LostRows | null = null
  const idleRemoved = command?.kind === 'forget-idle' && value === true ? writes.records.remove : []
  for (const sessionId of [...idleRemoved, ...writes.records.upsert.map(([id]) => id)]) {
    const before = beforeState.records.get(sessionId)
    const after = afterState.records.get(sessionId)
    if (!before || (after && unchanged(before, after))) {
      continue
    }
    const active = new Set<string>()
    for (const { handle } of after?.providerHandleChain ?? []) {
      active.add(ownedConversationKey(after!.provider, handle.nativeId))
    }
    let accountHomeJson: string | undefined
    for (const { handle } of before.providerHandleChain) {
      if (!active.has(ownedConversationKey(before.provider, handle.nativeId))) {
        accountHomeJson ??= JSON.stringify(before.accountHome)
        const row = {
          provider: before.provider,
          nativeId: handle.nativeId,
          sessionId,
          accountHomeJson
        }
        lost = lose(lost, row, false)
      }
    }
    const handoff = after ? intactHandoffOwnedRows(after) : []
    for (const row of intactHandoffOwnedRows(before)) {
      const key = ownedConversationKey(row.provider, row.nativeId)
      if (
        !active.has(key) &&
        !handoff.some((r) => ownedConversationKey(r.provider, r.nativeId) === key)
      ) {
        lost = lose(lost, row, true)
      }
    }
  }
  if (!lost) {
    return null
  }
  const entries = [...lost.values()]
  return {
    upsert: entries.flatMap((e) => (e.overAbsent ? [] : [e.row])),
    upsertOverAbsent: entries.flatMap((e) => (e.overAbsent ? [e.row] : [])),
    removeBySessionIds: []
  }
}
