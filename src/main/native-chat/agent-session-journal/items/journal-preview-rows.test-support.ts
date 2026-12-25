import Database from '../../../sqlite/sync-database'
import type { AgentJournalRenderItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { readAgentJournalTurn } from '../../../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import { migrateJournalDomainSchema } from '../database/journal-domain-schema'
import { journalSqlReads, type JournalSqlReads } from '../journal-sql-reads'
import { readJournalSqlPoint, type JournalSqlPointReadResult } from '../journal-sql-point-read'
import type { StructuredAgentSessionHistoryJournal } from '../../agent-session-wire/journal-ingress/structured-agent-session-journal-views'

export const PREVIEW_TARGET = { sessionId: 'chat', epoch: 'epoch' }
export const PREVIEW_PREFIX: readonly [sessionId: string, epoch: string] = [
  PREVIEW_TARGET.sessionId,
  PREVIEW_TARGET.epoch
]

/** A migrated journal holding one chat, rows written by `insertPreviewRow`. */
export function previewJournalDatabase(): Database.Database {
  const db = new Database(':memory:')
  migrateJournalDomainSchema(db)
  db.prepare(`INSERT INTO journal_chat_state(session_id,workspace_id,epoch,last_sequence,highest_fence)
    VALUES(?,'workspace',?,1000000,1)`).run(PREVIEW_TARGET.sessionId, PREVIEW_TARGET.epoch)
  return db
}

/** A row as an older build may have saved it: whatever its size, with the index columns reads use. */
export function insertPreviewRow(
  db: Database.Database,
  item: AgentJournalRenderItem,
  payloadJson = JSON.stringify(item)
): void {
  const { body } = item
  const lifecycle =
    body.kind === 'tool-call' ? body.state : (readAgentJournalTurn(body)?.state ?? null)
  db.prepare(`INSERT INTO journal_items(session_id,epoch,item_id,ordinal,revision,sequence,
      sequence_index,owner_fence,kind,lifecycle_state,producer_agent_id,payload_json)
    VALUES(?,?,?,(SELECT COALESCE(MAX(ordinal),-1)+1 FROM journal_items WHERE session_id=? AND epoch=?),
      ?,?,?,1,?,?,?,?)`).run(
    ...PREVIEW_PREFIX,
    item.itemId,
    ...PREVIEW_PREFIX,
    item.revision,
    item.sequence,
    item.sequenceIndex ?? 0,
    body.kind,
    lifecycle,
    item.agentId ?? null,
    payloadJson
  )
}

/** The chat's reads, run in-process; `onReply` sees every reply as the reader would post it. */
export function previewJournalReads(
  db: Database.Database,
  onReply: (reply: JournalSqlPointReadResult) => void = () => {}
): JournalSqlReads {
  return journalSqlReads(
    {
      point: async (request) => {
        const reply = readJournalSqlPoint(db, request)
        onReply(reply)
        return reply
      }
    },
    PREVIEW_TARGET.sessionId
  )
}

/** The same reads with every preview visit turned into a whole one. */
export function wholeItemReads(reads: JournalSqlReads): JournalSqlReads {
  return {
    ...reads,
    visitItems: (filter, visit) => {
      const { outputs: _outputs, ...whole } = filter
      return reads.visitItems(whole, visit)
    }
  }
}

export function previewHistoryJournal(
  reads: JournalSqlReads
): StructuredAgentSessionHistoryJournal {
  return {
    cursor: () => ({ epoch: PREVIEW_TARGET.epoch, sequence: 1000000 }),
    reads,
    readInOrder: async <T>(read: (held: JournalSqlReads) => T | Promise<T>): Promise<T> =>
      await read(reads)
  }
}
