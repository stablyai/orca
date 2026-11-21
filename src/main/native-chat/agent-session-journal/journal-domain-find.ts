import type Database from '../../sqlite/sync-database'
import type { AgentJournalCursor } from '../../../shared/agent-session/journal/agent-session-journal-identity'
import { projectStructuredItemToNativeChat } from '../../../shared/agent-session/view/structured-agent-session-projection'
import type { NativeChatFindDocument } from '../../../shared/native-chat/find/native-chat-session-find'
import {
  countNativeChatFindSegments,
  foldNativeChatFindQuery,
  nativeChatFindSegments,
  nativeChatFindSourceMayMatch,
  nativeChatFindSourceText
} from '../../../shared/native-chat/find/native-chat-find-text'
import { readJournalSqlProjection } from './journal-sql-read-transaction'
import { readItemsByKindPage } from './journal-items-by-kind-page'

const PAGE_SIZE = 128
type Document = NativeChatFindDocument & { sequence: number; sequenceIndex: number }

export type JournalFindPageRequest = {
  kind: 'find-page'
  query: string
  afterOrdinal: number
  revision: AgentJournalCursor
}

export type JournalFindPage = {
  kind: 'find-page'
  nextOrdinal: number | null
  documents: Document[]
  changed?: true
}

export function readJournalFindPage(
  db: Database.Database,
  sessionId: string,
  request: JournalFindPageRequest
): JournalFindPage {
  return readJournalSqlProjection(db, sessionId, ({ epoch, prefix }) => {
    const { last_sequence: sequence } = db
      .prepare('SELECT last_sequence FROM journal_chat_state WHERE session_id=?')
      .get(sessionId)!
    if (epoch !== request.revision.epoch || sequence !== request.revision.sequence) {
      return { kind: 'find-page', documents: [], nextOrdinal: null, changed: true }
    }
    const headers = db
      .prepare(`SELECT item_id, ordinal FROM journal_items INDEXED BY journal_items_kind
      WHERE session_id=? AND epoch=? AND hidden=0 AND kind='message' AND ordinal>?
      AND root=1 AND subagent_row=0 AND message_role IN ('user', 'assistant')
      ORDER BY ordinal LIMIT ?`)
      .all(...prefix, request.afterOrdinal, PAGE_SIZE + 1)
    const chosen = headers.slice(0, PAGE_SIZE)
    const next = headers.length > PAGE_SIZE ? Number(chosen.at(-1)!.ordinal) : null
    const page = readItemsByKindPage(db, prefix, chosen, next)
    const folded = foldNativeChatFindQuery(request.query)
    const documents: Document[] = []
    for (const item of page.items) {
      const message = projectStructuredItemToNativeChat(item)
      const source = message && (message.drawnMarkdown ?? nativeChatFindSourceText(message))
      const count =
        source && nativeChatFindSourceMayMatch(source, folded)
          ? countNativeChatFindSegments(nativeChatFindSegments(source), folded)
          : 0
      documents.push({
        entryId: item.itemId,
        count,
        sequence: item.sequence,
        sequenceIndex: item.sequenceIndex ?? 0
      })
    }
    return { kind: 'find-page', nextOrdinal: page.nextOrdinal, documents }
  })
}
