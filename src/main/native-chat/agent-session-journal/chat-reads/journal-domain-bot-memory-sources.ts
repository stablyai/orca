import type { AgentJournalRenderItem } from '#shared/agent-session/journal/agent-session-journal-types'
import {
  type BotMemorySources,
  type BotMemoryAfter,
  type BotMemoryRowSource,
  botMemoryRowSource,
  gatherBotMemorySources
} from '#shared/bots/turns/bot-memory-source'
import { journalDomainContextHead } from '../continuation/journal-sql-continuation-context'
import type { JournalSqlScope } from './journal-sql-scope'

const PAGE = 256

/** The outside sources of the epoch's person messages after `after` (all when null or a position
 *  in another epoch), in journal order: only user-message rows are decoded, a page at a time, and
 *  only what a label can show is held or leaves the worker. */
export function readJournalDomainBotMemorySources(
  scope: JournalSqlScope,
  after: BotMemoryAfter
): BotMemorySources {
  const gathered = gatherBotMemorySources()
  const from =
    after !== null && typeof after === 'object'
      ? after.epoch === journalDomainContextHead(scope.db, scope).epoch
        ? after.sequence
        : null
      : after
  if (from === null) {
    const sources: {
      source: BotMemoryRowSource
      sequence: number
      sequenceIndex: number
      ordinal: number
    }[] = []
    for (const row of scope.db
      .prepare(`SELECT sequence,sequence_index,ordinal,payload_json
        FROM journal_items INDEXED BY journal_items_user_message
        WHERE session_id=? AND epoch=? AND hidden=0 AND kind='message' AND message_role='user'
        ORDER BY ordinal`)
      .iterate(...scope.prefix)) {
      const read = scope.examined(row)
      const source = botMemoryRowSource(
        scope.decode<AgentJournalRenderItem>(read.payload_json).body
      )
      if (!source) {
        continue
      }
      sources.push({
        source,
        sequence: Number(read.sequence),
        sequenceIndex: Number(read.sequence_index),
        ordinal: Number(read.ordinal)
      })
    }
    sources.sort(
      (a, b) =>
        a.sequence - b.sequence || a.sequenceIndex - b.sequenceIndex || a.ordinal - b.ordinal
    )
    for (const entry of sources) {
      gathered.source(entry.source)
    }
    return gathered.read()
  }
  const statement = scope.db.prepare(`SELECT sequence,sequence_index,ordinal,payload_json
    FROM journal_items INDEXED BY journal_items_visible_position
    WHERE session_id=? AND epoch=? AND hidden=0 AND kind='message' AND message_role='user'
    AND (sequence,sequence_index,ordinal)>(?,?,?) ORDER BY sequence,sequence_index,ordinal LIMIT ${PAGE}`)
  let position = [from, Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER]
  for (;;) {
    const rows = statement.all(...scope.prefix, ...position)
    for (const row of rows) {
      const read = scope.examined(row)
      position = [Number(read.sequence), Number(read.sequence_index), Number(read.ordinal)]
      gathered.row(scope.decode<AgentJournalRenderItem>(read.payload_json).body)
    }
    if (rows.length < PAGE) {
      return gathered.read()
    }
  }
}
