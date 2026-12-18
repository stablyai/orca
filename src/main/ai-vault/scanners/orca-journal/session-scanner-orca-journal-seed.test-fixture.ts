import { agentSessionRecordFixture } from '../../../../shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { AgentSessionProviderHandle } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import Database from '../../../sqlite/sync-database'
import { JOURNAL_DOMAIN_SCHEMA_001 } from '../../../native-chat/agent-session-journal/database/journal-domain-schema-001'
import { ensureJournalTextTailTable } from '../../../native-chat/agent-session-journal/database/journal-text-tail-schema'

type SeedMessage = {
  itemId: string
  ordinal: number
  role: 'user' | 'assistant'
  text: string
  createdAt?: number
  tailText?: string
}

type SeedChat = {
  record: AgentSessionRecord
  lastActivityAt: number
  lastSequence: number
  messages: readonly SeedMessage[]
  forgotten?: boolean
}

export function acpHandle(
  agent: 'devin' | 'cursor' | 'antigravity',
  nativeId: string
): AgentSessionProviderHandle {
  return { transport: 'acp', agent, nativeId }
}

export function makeRecord(overrides: {
  sessionId: string
  provider: AgentSessionRecord['provider']
  workspaceId: string
  workspaceKind?: 'git-worktree' | 'folder'
  launchDirectory?: string
  conversationName?: string
  handle?: AgentSessionProviderHandle
  createdAt?: number
}): AgentSessionRecord {
  const base = agentSessionRecordFixture()
  const handle = overrides.handle ?? acpHandle('devin', `native-${overrides.sessionId}`)
  return {
    ...base,
    sessionId: overrides.sessionId,
    provider: overrides.provider,
    createdAt: overrides.createdAt ?? 1_775_000_000_000,
    location: {
      executionHostId: 'local',
      wslDistro: null,
      workspaceId: overrides.workspaceId,
      workspaceKind: overrides.workspaceKind ?? 'git-worktree'
    },
    ...(overrides.launchDirectory ? { launchDirectory: overrides.launchDirectory } : {}),
    ...(overrides.conversationName ? { conversationName: overrides.conversationName } : {}),
    providerHandleChain: [
      {
        ...base.providerHandleChain[0]!,
        linkId: `link-${overrides.sessionId}`,
        handle
      }
    ]
  }
}

export function seedJournalDb(dbPath: string, chats: readonly SeedChat[]): void {
  const db = new Database(dbPath)
  try {
    db.pragma('synchronous = OFF')
    db.exec('BEGIN')
    db.exec(JOURNAL_DOMAIN_SCHEMA_001)
    ensureJournalTextTailTable(db)
    for (const chat of chats) {
      const { sessionId } = chat.record
      const workspaceId = chat.record.location.workspaceId
      db.prepare('INSERT INTO agent_session_records(session_id, record_json) VALUES (?, ?)').run(
        sessionId,
        JSON.stringify(chat.record)
      )
      db.prepare(
        `INSERT INTO journal_chat_state(session_id, workspace_id, epoch, last_sequence, highest_fence, last_activity_at)
         VALUES (?, ?, 'epoch-1', ?, 1, ?)`
      ).run(sessionId, workspaceId, chat.lastSequence, chat.lastActivityAt)
      if (chat.forgotten) {
        db.prepare('INSERT INTO agent_session_store_meta(key, value) VALUES (?, ?)').run(
          `journal.forgotten-chat:${sessionId}`,
          '{}'
        )
      }
      for (const message of chat.messages) {
        const observedAt = message.createdAt ?? chat.lastActivityAt
        const payload = {
          itemId: message.itemId,
          revision: 1,
          sequence: message.ordinal,
          observedAt,
          body: {
            kind: 'message',
            role: message.role,
            blocks: [{ type: 'text', text: message.text }]
          }
        }
        db.prepare(
          `INSERT INTO journal_items(
             session_id, epoch, item_id, ordinal, revision, sequence, sequence_index,
             owner_fence, hidden, root, kind, message_role, payload_json
           ) VALUES (?, 'epoch-1', ?, ?, 1, ?, 0, 1, 0, 1, 'message', ?, ?)`
        ).run(
          sessionId,
          message.itemId,
          message.ordinal,
          message.ordinal,
          message.role,
          JSON.stringify(payload)
        )
        if (message.tailText) {
          db.prepare(
            `INSERT INTO journal_text_tail(
               session_id, epoch, item_id, seq, text, saved_chars, folded_chars, saved_hash, skeleton
             ) VALUES (?, 'epoch-1', ?, 2, ?, 0, 0, '', '')`
          ).run(sessionId, message.itemId, message.tailText)
        }
      }
    }
    db.exec('COMMIT')
  } catch (err) {
    try {
      db.exec('ROLLBACK')
    } catch {
      // Ignore rollback errors if no transaction is active.
    }
    throw err
  } finally {
    db.close()
  }
}
