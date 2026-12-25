import type { AgentJournalRenderItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import {
  type BotMemorySources,
  gatherBotMemorySources
} from '../../../../shared/bots/bot-memory-source'
import type { JournalSqlScope } from './journal-sql-scope'
import { journalCanonicalItemId } from '../history/journal-sql-item-reads'

const PAGE = 256

/** The outside sources of the epoch's person messages after `after` (all when null), in journal
 *  order: only user-message rows are decoded, a page at a time, and only what a label can show is
 *  held or leaves the worker. */
export function readJournalDomainBotMemorySources(
  scope: JournalSqlScope,
  after: number | null
): BotMemorySources {
  const statement = scope.db.prepare(`SELECT sequence,sequence_index,ordinal,payload_json
    FROM journal_items INDEXED BY journal_items_visible_position
    WHERE session_id=? AND epoch=? AND hidden=0 AND kind='message' AND message_role='user'
    AND (sequence,sequence_index,ordinal)>(?,?,?) ORDER BY sequence,sequence_index,ordinal LIMIT ${PAGE}`)
  const gathered = gatherBotMemorySources()
  let position = [after ?? -1, Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER]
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

/** Highest sequence belonging to completed turns and strictly before any currently running turn's
 *  opener; null when no ended root turn exists yet. */
export function readJournalDomainCompletedTurnFloor(scope: JournalSqlScope): number | null {
  const latestRaw = scope.db
    .prepare(`SELECT item_id,sequence,opener_item_id FROM journal_items INDEXED BY journal_items_kind
      WHERE session_id=? AND epoch=? AND hidden=0 AND kind='turn' AND root=1
      AND lifecycle_state IS NOT NULL AND lifecycle_state NOT IN ('running','unverifiable')
      ORDER BY ordinal DESC LIMIT 1`)
    .get(...scope.prefix)
  if (!latestRaw) {
    return null
  }
  const latest = scope.examined(latestRaw)
  let maxCompletedSeq = Number(latest.sequence)
  const stopRaw = scope.db
    .prepare(`SELECT MAX(sequence) AS max_seq FROM journal_items INDEXED BY journal_items_stop_turn
      WHERE session_id=? AND epoch=? AND hidden=0 AND turn_item_id=?`)
    .get(...scope.prefix, String(latest.item_id))
  if (stopRaw) {
    const stop = scope.examined(stopRaw)
    if (stop.max_seq !== null && stop.max_seq !== undefined) {
      maxCompletedSeq = Math.max(maxCompletedSeq, Number(stop.max_seq))
    }
  }
  const openerStmt = scope.db.prepare(
    'SELECT sequence FROM journal_items WHERE session_id=? AND epoch=? AND hidden=0 AND item_id=?'
  )
  const canonical = journalCanonicalItemId(scope.db, scope.prefix)
  const openerSeqOf = (openerItemId: unknown): number | null => {
    if (openerItemId === null || openerItemId === undefined) {
      return null
    }
    const rawId = String(openerItemId)
    const canonicalId = canonical(rawId)
    const row =
      openerStmt.get(...scope.prefix, canonicalId) ??
      (canonicalId !== rawId ? openerStmt.get(...scope.prefix, rawId) : undefined)
    return row ? Number(scope.examined(row).sequence) : null
  }
  const latestOpenerSeq = openerSeqOf(latest.opener_item_id)
  if (latestOpenerSeq !== null) {
    maxCompletedSeq = Math.max(maxCompletedSeq, latestOpenerSeq)
  }
  const runningRows = scope.db
    .prepare(`SELECT sequence,opener_item_id FROM journal_items INDEXED BY journal_items_unsettled
      WHERE session_id=? AND epoch=? AND hidden=0
      AND (lifecycle_state IN ('running','pending') OR live_work=1)
      AND lifecycle_state='running' AND root=1 AND kind='turn'`)
    .all(...scope.prefix)
  let minRunningSeq: number | null = null
  for (const raw of runningRows) {
    const row = scope.examined(raw)
    const seq = Number(row.sequence)
    const openerSeq = openerSeqOf(row.opener_item_id)
    const candidate = openerSeq === null ? seq : Math.min(seq, openerSeq)
    minRunningSeq = minRunningSeq === null ? candidate : Math.min(minRunningSeq, candidate)
  }
  const floor =
    minRunningSeq === null ? maxCompletedSeq : Math.min(maxCompletedSeq, minRunningSeq - 1)
  return floor >= 0 ? floor : null
}
