import {
  projectAgentSessionConversationOutline,
  type AgentSessionConversationOutlineEntry
} from '#shared/agent-session/view/messages/agent-session-conversation-outline'
import type { AgentJournalSubmission } from '#shared/agent-session/journal/agent-session-journal-types'
import { boundJournalConversationOutline } from './journal-outline-budget'
import type { JournalOutlineSource } from './journal-domain-outline-source'
import {
  OUTLINE_SOURCE_ROW_SQL,
  SEND_PLACE_ROW_SQL
} from '../database/journal-submission-window-indexes'
import { hasJournalLookupIndex } from '../database/journal-sql-index-presence'
import { journalDomainContextHead } from '../continuation/journal-sql-continuation-context'
import type { JournalSqlScope } from '../chat-reads/journal-sql-scope'
import {
  journalOutlineRowsStandAlone,
  planJournalOutlineCache,
  readSavedJournalOutline,
  type JournalOutlineRows,
  type SavedJournalOutline
} from './journal-outline-checkpoint'

// The send index skips tools and diffs but sorts ties. Keep the ordered scan for dense outlines.
function outlineSourceIndex({ db, prefix }: JournalSqlScope, after: number): string | null {
  if (hasJournalLookupIndex(db, 'journal_items_outline_source')) {
    return 'journal_items_outline_source'
  }
  if (!hasJournalLookupIndex(db, 'journal_items_send_place')) {
    return null
  }
  const dense = db
    .prepare(`SELECT 1 FROM journal_items INDEXED BY journal_items_send_place
      WHERE session_id=? AND epoch=? AND sequence>? AND ${SEND_PLACE_ROW_SQL} LIMIT 1 OFFSET 64`)
    .get(...prefix, after)
  return dense ? null : 'journal_items_send_place'
}

/** The chat's rows after its saved finished questions, or all of them. */
function readOutlineRows(scope: JournalSqlScope, saved?: SavedJournalOutline): JournalOutlineRows {
  const { db, prefix } = scope
  const after = saved?.sequence ?? -1
  const sourceIndex = outlineSourceIndex(scope, after)
  const sourcesSql = sourceIndex
    ? `SELECT outline_source_json,sequence,ordinal FROM journal_items
    INDEXED BY ${sourceIndex} WHERE session_id=? AND epoch=? AND sequence>? AND ${OUTLINE_SOURCE_ROW_SQL}
    ORDER BY sequence,sequence_index,ordinal`
    : // Only root rows keep a source; walking every visible row reads each subagent row's payload.
      `SELECT outline_source_json,sequence,ordinal FROM journal_items
    INDEXED BY journal_items_root_position WHERE session_id=? AND epoch=? AND sequence>?
    AND hidden=0 AND root=1 AND outline_source_json IS NOT NULL ORDER BY sequence,sequence_index,ordinal`
  return {
    rows: db
      .prepare(sourcesSql)
      .all(...prefix, after)
      .map((row) => ({
        sequence: Number(row.sequence),
        ordinal: Number(row.ordinal),
        source: scope.decode<JournalOutlineSource>(row.outline_source_json)
      })),
    sends: db
      .prepare(`SELECT outline_json,ordinal FROM journal_submission_attempts
    INDEXED BY journal_submission_ordinal WHERE session_id=? AND epoch=? AND ordinal>? AND current=1 ORDER BY ordinal`)
      .all(...prefix, saved?.sendOrdinal ?? -1)
      .map((row) => ({
        ordinal: Number(row.ordinal),
        submission: scope.decode<AgentJournalSubmission>(row.outline_json)
      }))
  }
}

function projectOutlineRows({
  rows,
  sends
}: JournalOutlineRows): AgentSessionConversationOutlineEntry[] {
  const byId = new Map(rows.map(({ source }) => [source.item.itemId, source]))
  return projectAgentSessionConversationOutline(
    rows.map(({ source }) => source.item),
    sends.map(({ submission }) => submission),
    (messages, keys) => {
      const replies = new Map<string, string>()
      for (let index = messages.length - 1; index >= 0; index--) {
        const key = keys[index]
        const reply = byId.get(messages[index].id)?.reply
        if (key !== undefined && reply && !replies.has(key)) {
          replies.set(key, reply)
        }
      }
      return replies
    },
    {
      projectItems: (items) =>
        items.flatMap((item) => {
          const message = byId.get(item.itemId)?.message
          return message ? [message] : []
        }),
      userPreview: (message) => byId.get(message.id)!.preview!
    }
  )
}

/** Finished questions come from the saved part; only rows after it are read and grouped. */
export function readJournalDomainOutline(scope: JournalSqlScope, budgetBytes: number) {
  const { db, prefix } = scope
  const head = db
    .prepare('SELECT last_sequence FROM journal_chat_state WHERE session_id=? AND epoch=?')
    .get(...prefix)!
  const saved = readSavedJournalOutline(scope)
  let base = saved
  let read = readOutlineRows(scope, base)
  if (base && !journalOutlineRowsStandAlone(read)) {
    base = undefined
    read = readOutlineRows(scope)
  }
  const entries = projectOutlineRows(read)
  return {
    outline: boundJournalConversationOutline(
      { sessionId: scope.sessionId, cursor: journalDomainContextHead(db, scope) },
      [...(base?.entries ?? []), ...entries],
      budgetBytes
    ),
    cache: planJournalOutlineCache(
      scope,
      Number(head.last_sequence),
      { read, entries, base, saved },
      projectOutlineRows
    )
  }
}
