import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import { JOURNAL_DOMAIN_SCHEMA_001 } from '../../../native-chat/agent-session-journal/database/journal-domain-schema-001'
import { ensureJournalTextTailTable } from '../../../native-chat/agent-session-journal/database/journal-text-tail-schema'
import Database from '../../../sqlite/sync-database'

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

export function seedJournalDb(dbPath: string, chats: readonly SeedChat[]): void {
  const db = new Database(dbPath)
  try {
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
  } finally {
    db.close()
  }
}
