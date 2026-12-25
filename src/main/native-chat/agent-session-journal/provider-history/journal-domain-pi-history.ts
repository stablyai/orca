import {
  agentJournalItemKey,
  parseAgentJournalItemKey
} from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import type { PiHistoryJournalView } from '../../../pi/rpc/history/rpc-history-journal-view'
import { latestReceiptSequence } from '../input-order/journal-sql-input-reads'
import type { JournalSqlScope } from '../chat-reads/journal-sql-scope'

export function readJournalDomainPiHistory(
  scope: JournalSqlScope,
  lineage: ReadonlySet<string>,
  agent: string = 'pi'
): Pick<PiHistoryJournalView, 'ownWorkSequence' | 'accounted' | 'lastImported'> {
  const { db, prefix } = scope
  const entries = db.prepare(`SELECT item_id,ordinal,sequence FROM journal_items
    WHERE session_id=? AND epoch=? AND item_id>=? AND item_id<? AND hidden=0
    AND kind IN ('message','tool-call','diff','approval','question','status','turn')`)
  let lastImported: PiHistoryJournalView['lastImported']
  let lastOrdinal = -1
  const records = new Map<string, number>()
  for (const sessionId of lineage) {
    const start = agentJournalItemKey({ provider: 'legacy', agent, sessionId, recordId: '' })
    for (const row of entries.iterate(...prefix, start, `${start.slice(0, -1)};`)) {
      const identity = parseAgentJournalItemKey(String(row.item_id))
      if (identity?.provider === 'legacy' && identity.sessionId === sessionId) {
        if (
          Number(row.ordinal) > lastOrdinal &&
          !identity.recordId.startsWith('continued-outside:')
        ) {
          lastOrdinal = Number(row.ordinal)
          lastImported = { entry: identity.recordId, sequence: Number(row.sequence) }
        }
        records.set(
          identity.recordId,
          Math.min(records.get(identity.recordId) ?? Infinity, Number(row.ordinal))
        )
      }
    }
  }
  let ownWorkSequence = latestReceiptSequence(scope)
  // Imported turns in this lineage are already accounted for, not new work by the chat.
  for (const row of db
    .prepare(`SELECT sequence,item_id FROM journal_items INDEXED BY journal_items_turn_marker
    WHERE session_id=? AND epoch=? AND hidden=0 AND turn_marker=1 AND kind='turn' AND sequence>?
    ORDER BY sequence DESC`)
    .iterate(...prefix, ownWorkSequence)) {
    const identity = parseAgentJournalItemKey(String(row.item_id))
    if (
      identity?.provider === 'legacy' &&
      identity.agent === agent &&
      lineage.has(identity.sessionId)
    ) {
      continue
    }
    ownWorkSequence = Number(row.sequence)
    break
  }
  const prompt = db
    .prepare(`SELECT MAX(i.sequence) AS sequence FROM journal_items i
    WHERE i.session_id=? AND i.epoch=? AND i.hidden=0 AND i.kind='message'
    AND i.item_id>='orca:' AND i.item_id<'orca;' AND i.sequence>?
    AND NOT EXISTS (SELECT 1 FROM journal_submission_attempts a
    WHERE a.session_id=i.session_id AND a.epoch=i.epoch AND a.current=1 AND a.item_id=i.item_id
    AND a.accepted_sequence IS NOT NULL AND a.queued=1)`)
    .get(...prefix, ownWorkSequence)
  return {
    ...(lastImported ? { lastImported } : {}),
    accounted: new Set([...records].sort((a, b) => a[1] - b[1]).map(([id]) => id)),
    ownWorkSequence: Number(prompt?.sequence ?? ownWorkSequence)
  }
}
