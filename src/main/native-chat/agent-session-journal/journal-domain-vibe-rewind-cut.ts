import {
  isVibeRewindItem,
  isVibeRewindTurn
} from '../../../shared/agent-session/lifecycle/rewind/agent-session-rewind'
import type { SqliteRow } from '../../sqlite/sqlite-statement'
import type { JournalRewindCut, JournalRewindSelection } from './rewind/journal-domain-rewind-cut'
import { rewindPosition } from './rewind/journal-domain-rewind-membership'
import type { JournalSqlScope } from './chat-reads/journal-sql-scope'

export function planVibeRewindCut(
  scope: JournalSqlScope,
  target: JournalRewindSelection,
  selected: SqliteRow,
  providerItemId: string,
  floor: number
) {
  const namespace = { sessionId: scope.sessionId, nativeId: target.nativeId }
  if (
    selected.root !== 1 ||
    selected.kind !== 'message' ||
    selected.turn_scope_kind === 'unknown' ||
    selected.message_role !== 'user' ||
    (selected.dispatch_state !== null && selected.dispatch_state !== 'accepted') ||
    !isVibeRewindItem(namespace, target.itemId, true) ||
    !isVibeRewindItem(namespace, providerItemId, true)
  ) {
    return null
  }
  // Existing sends have thread scope; the lifecycle record names the stable opener or its echo.
  const turns = scope.db
    .prepare(`SELECT item_id,opener_item_id,provider_turn_id FROM journal_items INDEXED BY journal_items_opener
    WHERE session_id=? AND epoch=? AND hidden=0 AND root=1 AND sequence>? AND opener_item_id IN (
      SELECT ? UNION SELECT provider_item_id FROM journal_item_aliases
        WHERE session_id=? AND epoch=? AND item_id=?) LIMIT 2`)
    .all(...scope.prefix, floor, target.itemId, ...scope.prefix, target.itemId)
  const turn = turns.length === 1 ? scope.examined(turns[0]!) : null
  if (
    !turn ||
    typeof turn.provider_turn_id !== 'string' ||
    !isVibeRewindItem(namespace, String(turn.opener_item_id), true) ||
    !isVibeRewindTurn(namespace, String(turn.item_id), turn.provider_turn_id) ||
    (selected.turn_item_id !== null && selected.turn_item_id !== turn.item_id)
  ) {
    return null
  }
  // A reused echo cannot prove which send opened the turn.
  if (
    turn.opener_item_id !== target.itemId &&
    scope.db
      .prepare(`SELECT 1 FROM journal_submission_attempts
    WHERE session_id=? AND epoch=? AND current=1 AND dispatch_state='accepted' AND item_id<>?
    AND provider_item_id=? LIMIT 1`)
      .get(...scope.prefix, target.itemId, turn.opener_item_id)
  ) {
    return null
  }
  const first = scope.db
    .prepare(`SELECT sequence,sequence_index,ordinal FROM journal_items
    WHERE session_id=?1 AND epoch=?2 AND hidden=0 AND sequence>?3 AND item_id=?4
    UNION ALL SELECT sequence,sequence_index,ordinal FROM journal_items
    WHERE session_id=?1 AND epoch=?2 AND hidden=0 AND sequence>?3 AND item_id=?5
    UNION ALL SELECT sequence,sequence_index,ordinal FROM journal_items INDEXED BY journal_items_stop_turn
    WHERE session_id=?1 AND epoch=?2 AND hidden=0 AND turn_item_id=?5 AND sequence>?3
    ORDER BY sequence,sequence_index,ordinal LIMIT 1`)
    .get(...scope.prefix, floor, target.itemId, turn.item_id)
  if (!first) {
    return null
  }
  const cut: JournalRewindCut = {
    floor,
    providerItemId,
    beforeTurnId: turn.provider_turn_id,
    keptTurnId: null
  }
  return {
    cut,
    membership: {
      floor,
      boundary: rewindPosition(scope.examined(first)),
      nativeId: target.nativeId,
      byTurnRecord: true
    }
  }
}
