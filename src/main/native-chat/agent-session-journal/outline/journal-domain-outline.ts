import {
  projectAgentSessionConversationOutline,
  type AgentSessionConversationOutlineEntry as Entry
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
  NOTHING_FINISHED,
  journalOutlineStaysFinished,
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

/** The chat's rows and sends that its finished questions do not cover. */
function readOutlineRows(
  scope: JournalSqlScope,
  { sequence, sendOrdinal, openSends }: SavedJournalOutline
): JournalOutlineRows {
  const { db, prefix } = scope
  const sourceIndex = outlineSourceIndex(scope, sequence)
  const sourcesSql = sourceIndex
    ? `SELECT outline_source_json FROM journal_items
    INDEXED BY ${sourceIndex} WHERE session_id=? AND epoch=? AND sequence>? AND ${OUTLINE_SOURCE_ROW_SQL}
    ORDER BY sequence,sequence_index,ordinal`
    : // Only root rows keep a source; walking every visible row reads each subagent row's payload.
      `SELECT outline_source_json FROM journal_items
    INDEXED BY journal_items_root_position WHERE session_id=? AND epoch=? AND sequence>?
    AND hidden=0 AND root=1 AND outline_source_json IS NOT NULL ORDER BY sequence,sequence_index,ordinal`
  const sendsSql = `SELECT outline_json,ordinal FROM journal_submission_attempts
    INDEXED BY journal_submission_ordinal WHERE session_id=? AND epoch=? AND current=1`
  return {
    rows: db
      .prepare(sourcesSql)
      .all(...prefix, sequence)
      .map((row) => scope.decode<JournalOutlineSource>(row.outline_source_json)),
    sends: db
      .prepare(`${sendsSql} AND ordinal IN (SELECT value FROM json_each(?))
    UNION ALL ${sendsSql} AND ordinal>? ORDER BY ordinal`)
      .all(...prefix, JSON.stringify(openSends), ...prefix, sendOrdinal)
      .map((row) => ({
        ordinal: Number(row.ordinal),
        submission: scope.decode<AgentJournalSubmission>(row.outline_json)
      }))
  }
}

function projectOutlineRows({ rows, sends }: JournalOutlineRows): Entry[] {
  const byId = new Map(rows.map((source) => [source.item.itemId, source]))
  return projectAgentSessionConversationOutline(
    rows.map(({ item }) => item),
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

/** An unchanged chat is answered from its saved row; a changed one reads only what came after. */
export function readJournalDomainOutline(scope: JournalSqlScope, budgetBytes: number) {
  const { db, prefix } = scope
  const state = db
    .prepare(
      'SELECT last_sequence,submissions_revision FROM journal_chat_state WHERE session_id=? AND epoch=?'
    )
    .get(...prefix)!
  const at = {
    head: Number(state.last_sequence),
    revision: Number(state.submissions_revision),
    budgetBytes
  }
  const source = { sessionId: scope.sessionId, cursor: journalDomainContextHead(db, scope) }
  const saved = readSavedJournalOutline(scope)
  const rest = saved?.rest
  if (
    rest?.head === at.head &&
    rest.revision === at.revision &&
    rest.budgetBytes === at.budgetBytes
  ) {
    const { sessionId, cursor } = source
    const { entries, omittedEntries } = rest.trimmed ?? {
      entries: [...saved!.entries, ...rest.entries],
      omittedEntries: 0
    }
    return {
      outline: { sessionId, humanMessagesOnly: true as const, cursor, entries, omittedEntries }
    }
  }
  let base = saved?.names.length ? saved : undefined
  let read = readOutlineRows(scope, base ?? NOTHING_FINISHED)
  if (base && !journalOutlineStaysFinished(base.names, read)) {
    base = undefined
    read = readOutlineRows(scope, NOTHING_FINISHED)
  }
  const entries = projectOutlineRows(read)
  const whole = [...(base?.entries ?? []), ...entries]
  const outline = boundJournalConversationOutline(source, whole, budgetBytes)
  return {
    outline,
    cache: planJournalOutlineCache(scope, at, read, entries, base, outline, projectOutlineRows)
  }
}
