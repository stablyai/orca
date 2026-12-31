import {
  projectAgentSessionConversationOutline,
  type AgentSessionConversationOutline
} from '#shared/agent-session/view/messages/agent-session-conversation-outline'
import type { AgentJournalSubmission } from '#shared/agent-session/journal/agent-session-journal-types'
import type Database from '../../../sqlite/sync-database'
import { boundJournalConversationOutline } from './journal-outline-budget'
import type { JournalOutlineSource } from './journal-domain-outline-source'
import {
  OUTLINE_SOURCE_ROW_SQL,
  SEND_PLACE_ROW_SQL
} from '../database/journal-submission-window-indexes'
import { hasJournalLookupIndex } from '../database/journal-sql-index-presence'
import { journalDomainContextHead } from '../continuation/journal-sql-continuation-context'
import type { JournalSqlScope } from '../chat-reads/journal-sql-scope'

// Earlier projections omitted prompt timestamps, folded restart messages or listed automation runs.
const OUTLINE_CACHE_VERSION = 4

export type JournalOutlineCache = {
  sessionId: string
  epoch: string
  sequence: number
  revision: number
  budgetBytes: number
  json: string
}

// The send index skips tools and diffs but sorts ties. Keep the ordered scan for dense outlines.
function outlineSourceIndex({ db, prefix }: JournalSqlScope): string | null {
  if (hasJournalLookupIndex(db, 'journal_items_outline_source')) {
    return 'journal_items_outline_source'
  }
  if (!hasJournalLookupIndex(db, 'journal_items_send_place')) {
    return null
  }
  const dense = db
    .prepare(`SELECT 1 FROM journal_items INDEXED BY journal_items_send_place
      WHERE session_id=? AND epoch=? AND ${SEND_PLACE_ROW_SQL} LIMIT 1 OFFSET 64`)
    .get(...prefix)
  return dense ? null : 'journal_items_send_place'
}

/** Cold reads reconstruct compact facts; ordinary writes never regroup the chat. */
export function readJournalDomainOutline(scope: JournalSqlScope, budgetBytes: number) {
  const { db, prefix } = scope
  const head = db
    .prepare(
      'SELECT last_sequence,submissions_revision FROM journal_chat_state WHERE session_id=? AND epoch=?'
    )
    .get(...prefix)!
  const sequence = Number(head.last_sequence)
  const revision = Number(head.submissions_revision)
  const stored = db
    .prepare(`SELECT outline_json FROM journal_outline_cache
    WHERE session_id=? AND epoch=? AND source_sequence=? AND source_revision=? AND budget_bytes=?`)
    .get(...prefix, sequence, revision, budgetBytes)
  if (stored) {
    try {
      const { cacheVersion, ...outline } = scope.decode<
        AgentSessionConversationOutline & { cacheVersion?: number }
      >(stored.outline_json)
      if (cacheVersion === OUTLINE_CACHE_VERSION) {
        return { outline }
      }
    } catch {
      // A damaged cache can be reconstructed from the current compact source.
    }
  }
  const sourceIndex = outlineSourceIndex(scope)
  const sourcesSql = sourceIndex
    ? `SELECT outline_source_json FROM journal_items
    INDEXED BY ${sourceIndex} WHERE session_id=? AND epoch=? AND ${OUTLINE_SOURCE_ROW_SQL}
    ORDER BY sequence,sequence_index,ordinal`
    : // Only root rows keep a source; walking every visible row reads each subagent row's payload.
      `SELECT outline_source_json FROM journal_items
    INDEXED BY journal_items_root_position WHERE session_id=? AND epoch=? AND hidden=0 AND root=1
    AND outline_source_json IS NOT NULL ORDER BY sequence,sequence_index,ordinal`
  const sources = db
    .prepare(sourcesSql)
    .all(...prefix)
    .map((row) => scope.decode<JournalOutlineSource>(row.outline_source_json))
  const byId = new Map(sources.map((source) => [source.item.itemId, source]))
  const submissions = db
    .prepare(`SELECT outline_json FROM journal_submission_attempts
    INDEXED BY journal_submission_ordinal WHERE session_id=? AND epoch=? AND current=1 ORDER BY ordinal`)
    .all(...prefix)
    .map((row) => scope.decode<AgentJournalSubmission>(row.outline_json))
  const entries = projectAgentSessionConversationOutline(
    sources.map((source) => source.item),
    submissions,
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
  const outline = boundJournalConversationOutline(
    { sessionId: scope.sessionId, cursor: journalDomainContextHead(db, scope) },
    entries,
    budgetBytes
  )
  return {
    outline,
    cache: {
      sessionId: scope.sessionId,
      epoch: scope.epoch,
      sequence,
      revision,
      budgetBytes,
      json: JSON.stringify({ ...outline, cacheVersion: OUTLINE_CACHE_VERSION })
    } satisfies JournalOutlineCache
  }
}

/** Cache admission is optional and rechecks the reader's exact source inside the sole writer. */
export function saveJournalDomainOutlineCache(
  db: Database.Database,
  cache: JournalOutlineCache
): boolean {
  const prefix = [cache.sessionId, cache.epoch] as const
  if (
    db
      .prepare(`SELECT 1 FROM journal_items INDEXED BY journal_items_unsettled
    WHERE session_id=? AND epoch=? AND hidden=0
    AND (lifecycle_state IN ('running','pending') OR live_work=1) LIMIT 1`)
      .get(...prefix) ||
    db
      .prepare(`SELECT 1 FROM journal_submission_attempts INDEXED BY journal_submission_sending
    WHERE session_id=? AND epoch=? AND current=1 AND dispatch_state='pending' LIMIT 1`)
      .get(...prefix)
  ) {
    return false
  }
  return (
    Number(
      db
        .prepare(`INSERT INTO journal_outline_cache
    (session_id,epoch,source_sequence,source_revision,budget_bytes,outline_json)
    SELECT session_id,epoch,last_sequence,submissions_revision,?,? FROM journal_chat_state
    WHERE session_id=? AND epoch=? AND last_sequence=? AND submissions_revision=?
    ON CONFLICT(session_id,epoch) DO UPDATE SET source_sequence=excluded.source_sequence,
    source_revision=excluded.source_revision,budget_bytes=excluded.budget_bytes,outline_json=excluded.outline_json`)
        .run(cache.budgetBytes, cache.json, ...prefix, cache.sequence, cache.revision).changes
    ) > 0
  )
}
