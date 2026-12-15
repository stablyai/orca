import {
  agentJournalItemKey,
  parseAgentJournalItemKey
} from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import type { JournalSqlScope } from '../../native-chat/agent-session-journal/journal-sql-scope'

export type ClaudeHistoryHead = { turns: number; newest?: string }

export function readClaudeHistoryHead(
  { db, prefix }: JournalSqlScope,
  sessionId: string
): ClaudeHistoryHead {
  const turns = db
    .prepare(`SELECT 1 FROM journal_items INDEXED BY journal_items_root_position
    WHERE session_id=? AND epoch=? AND root=1 AND hidden=0 AND kind='turn' LIMIT 2`)
    .all(...prefix).length
  const start = agentJournalItemKey({ provider: 'claude', sessionId, uuid: '' })
  const row = db
    .prepare(`SELECT item_id FROM journal_items INDEXED BY journal_items_root_position
    WHERE session_id=? AND epoch=? AND root=1 AND hidden=0 AND kind='message'
    AND item_id>=? AND item_id<? ORDER BY sequence DESC,sequence_index DESC,ordinal DESC LIMIT 1`)
    .get(...prefix, start, `${start.slice(0, -1)};`)
  const id = row && parseAgentJournalItemKey(String(row.item_id))
  return {
    turns,
    newest: id?.provider === 'claude' && id.sessionId === sessionId ? id.uuid : undefined
  }
}
