import {
  agentJournalItemKey,
  parseAgentJournalItemKey
} from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import type { PiHistoryJournalView } from '../../pi/rpc/history/rpc-history-journal-view'
import { latestReceiptSequence } from './journal-sql-input-reads'
import type { JournalSqlScope } from './journal-sql-scope'

export function readJournalDomainPiHistory(
  scope: JournalSqlScope,
  lineage: ReadonlySet<string>
): Pick<PiHistoryJournalView, 'ownWorkSequence' | 'accounted' | 'latestImport'> {
  const { db, prefix } = scope
  const entries = db.prepare(`SELECT item_id,ordinal,sequence,kind FROM journal_items
    WHERE session_id=? AND epoch=? AND item_id>=? AND item_id<? AND hidden=0
    AND kind IN ('message','tool-call','diff','approval','question','status','turn')`)
  const records = new Map<string, number>()
  let latestImport: PiHistoryJournalView['latestImport']
  let latestOrdinal = -1
  for (const sessionId of lineage) {
    const start = agentJournalItemKey({ provider: 'legacy', agent: 'pi', sessionId, recordId: '' })
    for (const row of entries.iterate(...prefix, start, `${start.slice(0, -1)};`)) {
      const identity = parseAgentJournalItemKey(String(row.item_id))
      if (identity?.provider === 'legacy' && identity.sessionId === sessionId) {
        // A settlement can write multiple items at one sequence. Its divider is not a Pi entry.
        const sequence = Number(row.sequence)
        const ordinal = Number(row.ordinal)
        if (
          row.kind !== 'status' &&
          (!latestImport ||
            sequence > latestImport.sequence ||
            (sequence === latestImport.sequence && ordinal > latestOrdinal))
        ) {
          latestImport = { entry: identity.recordId, sequence }
          latestOrdinal = ordinal
        }
        records.set(
          identity.recordId,
          Math.min(records.get(identity.recordId) ?? Infinity, ordinal)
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
      identity.agent === 'pi' &&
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
    ...(latestImport ? { latestImport } : {}),
    accounted: new Set([...records].sort((a, b) => a[1] - b[1]).map(([id]) => id)),
    ownWorkSequence: Number(prompt?.sequence ?? ownWorkSequence)
  }
}
