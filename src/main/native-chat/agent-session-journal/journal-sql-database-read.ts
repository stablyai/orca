import type Database from '../../sqlite/sync-database'
import {
  readPRWatchStorage,
  type PRWatchRead,
  type PRWatchReadValues
} from '../../github/pr-watch/pr-watch-storage'
import {
  readRewindCheckpointStorage,
  type RewindCheckpointRead,
  type RewindCheckpointReadResult
} from '../checkpoints/rewind-checkpoint-sqlite'
import { loadAgentSessionStoreRows } from '../../runtime/agent-session/records/agent-session-record-rows'
import type { LoadedAgentSessionStoreState } from '../../runtime/agent-session/records/agent-session-store-state'
import {
  storedAgentSessionBackground,
  type StoredAgentSessionBackground
} from '../../runtime/agent-session/records/agent-session-tab-table'
import { readCommandReceipt } from './writing/command-receipt-table'
import type { CommandReceiptScope } from './writing/command-receipt-schema'
import {
  journalLegacyCopySourceKey,
  journalLegacyFailureKey
} from './database/journal-legacy-source'
import {
  pendingJournalLegacyCompares,
  type JournalLegacyCompare
} from './database/journal-legacy-compare'
import { readForgottenJournalChats } from './journal-forgotten-chats'
import {
  JOURNAL_LEGACY_SOURCE_RECEIPT,
  type JournalLegacyAbsorbedSource
} from './database/journal-legacy-source-receipt'
import { JOURNAL_LEGACY_REVISIONS_KEPT } from './database/journal-legacy-reconcile'
import { readMeta } from './database/journal-legacy-reconcile-marks'
import { readDeletedChats } from './journal-deleted-chats'
import type { DeletedChat } from '../chat-deletion/deleted-chats'
import {
  hasUnsentJournalConnectorReply,
  readJournalConnectorReplies,
  readOwedJournalConnectorReplies
} from './connector-replies/journal-connector-replies-read'
import type { JournalConnectorReplyRow } from '../../../shared/agent-session/journal/journal-connector-reply'
import { readJournalCardStates, type JournalCardStateRow } from './card-state/journal-card-state'
import {
  prepareOversizedStoredOutputRow,
  type JournalStoredOutputPreparedRow
} from './journal-stored-output-oversized'

export type JournalSqlStoredRecords = Omit<LoadedAgentSessionStoreState, 'sessionTabs'> & {
  sessionTabs: [tabId: string, sessionId: string][] | null
  backgroundSessions: StoredAgentSessionBackground | null
}

/** Background conversion leaves a copy whose history failed to convert to an open. */
const UNFAILED_COPY = `NOT EXISTS (SELECT 1 FROM agent_session_store_meta f
  WHERE f.key='${journalLegacyFailureKey('')}'||c.session_id
    AND EXISTS (SELECT 1 FROM agent_session_store_meta m
      WHERE m.key='${journalLegacyCopySourceKey('')}'||c.session_id))`

/** A pending chat; epoch is null once its head is gone, generation settles exactly this entry. */
export type JournalRetiredHead = { sessionId: string; epoch: string | null; generation: number }

export type JournalSqlDatabaseRead =
  | { kind: 'pr-watch'; operation: PRWatchRead }
  | { kind: 'rewind-checkpoints'; operation: RewindCheckpointRead }
  | { kind: 'records'; unreconciled?: true }
  | { kind: 'receipt'; scope: CommandReceiptScope; operationId: string }
  | { kind: 'epoch'; sessionId: string }
  | { kind: 'sessions'; after: string | null }
  | { kind: 'chat-exists'; sessionId: string }
  | { kind: 'chat-copy-state'; sessionId: string }
  | { kind: 'message-chats'; messageId: string }
  | { kind: 'retired-heads'; after: string | null; through: string | null }
  | { kind: 'attachment-claims'; after: number }
  | { kind: 'attachment-sessions'; uploadId: string }
  | { kind: 'attachment-sweeps'; after: string | null }
  | { kind: 'legacy-compares'; after: string | null }
  | { kind: 'legacy-absorbed' }
  | { kind: 'forgotten-chats'; after: string | null }
  | { kind: 'deleted-chats' }
  | { kind: 'connector-replies'; sessionId?: string }
  | { kind: 'connector-replies-owed'; account: string; after: string | null; limit: number }
  | {
      kind: 'connector-reply-unsent'
      sessionId: string
      conversation: { source: string; externalId: string }
      turnStartedAt: number
    }
  | { kind: 'stored-output-prepare-oversized'; rowid: number }
  | { kind: 'card-states'; sessionId: string; surfaceIds: readonly string[] }

export type JournalSqlDatabaseReadResult =
  | { kind: 'pr-watch'; value: PRWatchReadValues[PRWatchRead['kind']] }
  | RewindCheckpointReadResult
  | { kind: 'records'; records: JournalSqlStoredRecords }
  | { kind: 'receipt'; receipt: ReturnType<typeof readCommandReceipt> }
  | { kind: 'epoch'; epoch: string | null }
  | { kind: 'sessions'; sessionIds: string[] }
  | { kind: 'chat-exists'; exists: boolean }
  | { kind: 'chat-copy-state'; state: ReturnType<typeof readJournalChatCopyState> }
  | { kind: 'message-chats'; sessionIds: string[] }
  | { kind: 'legacy-compares'; compares: JournalLegacyCompare[] }
  | ({ kind: 'legacy-absorbed' } & JournalLegacyAbsorbedSource)
  | { kind: 'retired-heads'; heads: JournalRetiredHead[]; through: string | null }
  | {
      kind: 'attachment-claims'
      claims: { rowid: number; uploadId: string; sessionId: string }[]
    }
  | { kind: 'attachment-sweeps'; uploadIds: string[] }
  | { kind: 'attachment-sessions'; sessionIds: string[] }
  | { kind: 'forgotten-chats'; sessionIds: string[] }
  | { kind: 'deleted-chats'; chats: DeletedChat[] }
  | { kind: 'connector-replies'; rows: JournalConnectorReplyRow[] }
  | { kind: 'connector-reply-unsent'; unsent: boolean }
  | { kind: 'card-states'; rows: JournalCardStateRow[] }
  | JournalStoredOutputPreparedRow

/** Profile metadata has no chat projection prerequisite; all reads still share one WAL snapshot. */
export function readJournalSqlDatabase(
  db: Database.Database,
  operation: JournalSqlDatabaseRead
): JournalSqlDatabaseReadResult {
  db.exec('BEGIN')
  try {
    const result = read(db, operation)
    db.exec('COMMIT')
    return result
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

function read(
  db: Database.Database,
  operation: JournalSqlDatabaseRead
): JournalSqlDatabaseReadResult {
  switch (operation.kind) {
    case 'pr-watch':
      return { kind: 'pr-watch', value: readPRWatchStorage(db, operation.operation) }
    case 'rewind-checkpoints':
      return {
        kind: 'rewind-checkpoints',
        value: readRewindCheckpointStorage(db, operation.operation)
      }
    case 'records': {
      const records = loadAgentSessionStoreRows(db, operation.unreconciled)
      return {
        kind: 'records',
        records: {
          ...records,
          sessionTabs: records.sessionTabs?.entries() ?? null,
          backgroundSessions: storedAgentSessionBackground(records.sessionTabs)
        }
      }
    }
    case 'receipt':
      return {
        kind: 'receipt',
        receipt: readCommandReceipt(db, operation.scope, operation.operationId)
      }
    case 'connector-replies':
      return {
        kind: 'connector-replies',
        rows: readJournalConnectorReplies(db, operation.sessionId)
      }
    case 'card-states':
      return {
        kind: 'card-states',
        rows: readJournalCardStates(db, operation.sessionId, operation.surfaceIds)
      }
    case 'connector-reply-unsent':
      return {
        kind: 'connector-reply-unsent',
        unsent: hasUnsentJournalConnectorReply(
          db,
          operation.sessionId,
          operation.conversation,
          operation.turnStartedAt
        )
      }
    case 'connector-replies-owed':
      return {
        kind: 'connector-replies',
        rows: readOwedJournalConnectorReplies(
          db,
          operation.account,
          operation.after,
          operation.limit
        )
      }
    case 'epoch':
      return {
        kind: 'epoch',
        epoch:
          db
            .prepare(
              'SELECT epoch FROM journal_chat_state WHERE session_id=? AND epoch IS NOT NULL'
            )
            .get(operation.sessionId)
            ?.epoch?.toString() ?? null
      }
    case 'legacy-compares':
      return {
        kind: 'legacy-compares',
        compares: pendingJournalLegacyCompares(db, operation.after)
      }
    case 'legacy-absorbed':
      // The original as the last complete older-Orca reconcile absorbed it.
      return {
        kind: 'legacy-absorbed',
        receipt: readMeta(db, JOURNAL_LEGACY_SOURCE_RECEIPT) ?? null,
        kept: readMeta(db, JOURNAL_LEGACY_REVISIONS_KEPT) !== undefined
      }
    case 'sessions': {
      const rows =
        operation.after === null
          ? db
              .prepare(
                `SELECT session_id FROM journal_chat_state c WHERE ${UNFAILED_COPY} ORDER BY session_id LIMIT 32`
              )
              .all()
          : db
              .prepare(`SELECT session_id FROM journal_chat_state c
                WHERE session_id>? AND ${UNFAILED_COPY} ORDER BY session_id LIMIT 32`)
              .all(operation.after)
      return { kind: 'sessions', sessionIds: rows.map((row) => String(row.session_id)) }
    }
    case 'retired-heads': {
      // A pass ends at the highest key pending when it began, so later arrivals can't extend it.
      const through =
        operation.through ??
        db.prepare('SELECT max(session_id) AS through FROM journal_retire_pending').get()?.through
      if (through === null || through === undefined) {
        return { kind: 'retired-heads', heads: [], through: null }
      }
      // The first page has no lower bound; later pages keep an indexed range from the cursor.
      const after = operation.after === null ? '' : 'pending.session_id>? AND '
      const rows = db
        .prepare(`SELECT pending.session_id,pending.generation,head.epoch FROM journal_retire_pending AS pending
          LEFT JOIN journal_chat_state AS head ON head.session_id=pending.session_id
          WHERE ${after}pending.session_id<=? ORDER BY pending.session_id LIMIT 16`)
        .all(...(operation.after === null ? [through] : [operation.after, through]))
      return {
        kind: 'retired-heads',
        through: String(through),
        heads: rows.map((row) => ({
          sessionId: String(row.session_id),
          epoch: row.epoch === null || row.epoch === undefined ? null : String(row.epoch),
          generation: Number(row.generation)
        }))
      }
    }
    case 'attachment-claims':
      return {
        kind: 'attachment-claims',
        claims: db
          .prepare(`SELECT rowid, upload_id, session_id FROM agent_session_attachment_claims
            WHERE rowid>? ORDER BY rowid LIMIT 128`)
          .all(operation.after)
          .map((row) => ({
            rowid: Number(row.rowid),
            uploadId: String(row.upload_id),
            sessionId: String(row.session_id)
          }))
      }
    case 'attachment-sessions':
      return {
        kind: 'attachment-sessions',
        sessionIds: db
          .prepare('SELECT session_id FROM agent_session_attachment_claims WHERE upload_id=?')
          .all(operation.uploadId)
          .map((row) => String(row.session_id))
      }
    case 'attachment-sweeps': {
      const rows =
        operation.after === null
          ? db
              .prepare(`SELECT upload_id FROM agent_session_attachment_sweeps
                ORDER BY upload_id LIMIT 128`)
              .all()
          : db
              .prepare(`SELECT upload_id FROM agent_session_attachment_sweeps
                WHERE upload_id>? ORDER BY upload_id LIMIT 128`)
              .all(operation.after)
      return { kind: 'attachment-sweeps', uploadIds: rows.map((row) => String(row.upload_id)) }
    }
    case 'forgotten-chats':
      return { kind: 'forgotten-chats', sessionIds: readForgottenJournalChats(db, operation.after) }
    case 'chat-copy-state':
      return { kind: 'chat-copy-state', state: readJournalChatCopyState(db, operation.sessionId) }
    case 'chat-exists':
      return {
        kind: 'chat-exists',
        exists: readJournalChatCopyState(db, operation.sessionId) !== 'absent'
      }
    case 'deleted-chats':
      return { kind: 'deleted-chats', chats: readDeletedChats(db) }
    case 'message-chats':
      return { kind: 'message-chats', sessionIds: readMessageChats(db, operation.messageId) }
    case 'stored-output-prepare-oversized':
      return prepareOversizedStoredOutputRow(db, operation.rowid)
  }
}

/** Chats whose current history holds a message by this id, sent or queued. No index leads with it:
 *  callers read this once per run Orca lost track of, never per message. */
function readMessageChats(db: Database.Database, messageId: string): string[] {
  const current = 'JOIN journal_chat_state c ON c.session_id=r.session_id AND c.epoch=r.epoch'
  return db
    .prepare(
      `SELECT r.session_id FROM journal_submission_attempts r ${current} WHERE r.message_id=?1 AND r.current=1
      UNION SELECT r.session_id FROM journal_queue_cards r ${current} WHERE r.message_id=?1`
    )
    .all(messageId)
    .map((row) => String(row.session_id))
}

/**
 * Whether a cleanup may delete the chat now: its rows are in this store (`copied`), it never had
 * any (`absent`), or an older Orca's copy of it is still being converted (`pending`).
 */
function readJournalChatCopyState(
  db: Database.Database,
  sessionId: string
): 'copied' | 'absent' | 'pending' {
  const row = db.prepare('SELECT epoch FROM journal_chat_state WHERE session_id=?').get(sessionId)
  return !row ? 'absent' : row.epoch === null ? 'pending' : 'copied'
}
