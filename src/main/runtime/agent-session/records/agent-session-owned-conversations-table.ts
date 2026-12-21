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
import { journalDeletedSession } from '../../../native-chat/agent-session-journal/journal-deleted-chats'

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

const INSERT = `INSERT INTO agent_session_owned_conversations (provider, native_id, session_id, account_home_json)
  VALUES (?, ?, ?, ?)`
const UPSERT = `${INSERT} ON CONFLICT(provider, native_id) DO UPDATE SET
  session_id = excluded.session_id, account_home_json = excluded.account_home_json`

// Unreadable records still have a row; the prior owner must be unchanged since it was read.
const REPLACE_ABSENT = `UPDATE agent_session_owned_conversations SET session_id = ?1, account_home_json = ?2
  WHERE provider = ?3 AND native_id = ?4 AND session_id = ?5
  AND NOT EXISTS (SELECT 1 FROM agent_session_records WHERE session_id = ?5)`

/** Persist the delta inside the record transaction and return what actually changed. */
export function writeAgentSessionOwnedConversations(
  db: Database.Database,
  delta: OwnedConversationsDelta
): OwnedConversationsDelta {
  if (delta.upsert.length > 0) {
    const stmt = db.prepare(UPSERT)
    delta.upsert.forEach((r) => stmt.run(r.provider, r.nativeId, r.sessionId, r.accountHomeJson))
  }
  const upsertOverAbsent = delta.upsertOverAbsent.length > 0 ? writeOverAbsent(db, delta) : []
  if (delta.removeBySessionIds.length > 0) {
    const stmt = db.prepare('DELETE FROM agent_session_owned_conversations WHERE session_id = ?')
    delta.removeBySessionIds.forEach((id) => stmt.run(id))
  }
  return { ...delta, upsertOverAbsent }
}

// A same-owner row is already stored; tombstones are consulted only after a different prior owner
// is found to have no record.
function writeOverAbsent(db: Database.Database, delta: OwnedConversationsDelta) {
  const owner = db.prepare(
    'SELECT session_id FROM agent_session_owned_conversations WHERE provider = ? AND native_id = ?'
  )
  const record = db.prepare('SELECT 1 FROM agent_session_records WHERE session_id = ?')
  const insert = db.prepare(INSERT)
  const replace = db.prepare(REPLACE_ABSENT)
  const kept = new Map<string, boolean>()
  return delta.upsertOverAbsent.filter((r) => {
    const prior = owner.get(r.provider, r.nativeId)?.session_id
    if (prior === undefined) {
      return insert.run(r.provider, r.nativeId, r.sessionId, r.accountHomeJson).changes > 0
    }
    const previous = String(prior)
    if (previous === r.sessionId) {
      return false
    }
    let keep = kept.get(previous)
    if (keep === undefined) {
      keep = record.get(previous) !== undefined || journalDeletedSession(db, previous)
      kept.set(previous, keep)
    }
    return (
      !keep &&
      replace.run(r.sessionId, r.accountHomeJson, r.provider, r.nativeId, previous).changes > 0
    )
  })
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
