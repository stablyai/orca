import type { AgentJournalCursor } from '#shared/agent-session/journal/agent-session-journal-identity'
import { SEND_EFFECTIVE_FENCE_SQL } from '../database/journal-submission-window-indexes'
import { journalDomainContextHead } from '../continuation/journal-sql-continuation-context'
import type { JournalSqlScope } from '../chat-reads/journal-sql-scope'

export type JournalSendContextRetained = {
  cursor: AgentJournalCursor
  retained: boolean
}

/** Most visible `status` rows inspected after the anchored send before falling back to full. */
export const SEND_CONTEXT_RETAINED_STATUS_ROW_CAP = 256

/**
 * Whether `operationId` was accepted under `fence` with no later `/clear` or compaction row at one
 * committed journal cursor. Uses indexed point/range lookups only (never enumerates send history or
 * non-status rows); past `SEND_CONTEXT_RETAINED_STATUS_ROW_CAP` status rows after the send, returns
 * `retained: false` so the caller safely falls back to the full preamble.
 */
export function readJournalDomainSendContextRetained(
  scope: JournalSqlScope,
  operationId: string,
  fence: number
): JournalSendContextRetained {
  const cursor = journalDomainContextHead(scope.db, scope)
  const send = scope.db
    .prepare(`SELECT item_id, dispatch_state, submitted_sequence, ${SEND_EFFECTIVE_FENCE_SQL} AS effective_fence
      FROM journal_submission_attempts INDEXED BY journal_submission_head
      WHERE session_id=? AND epoch=? AND message_id=? AND current=1`)
    .get(...scope.prefix, operationId)
  if (!send) {
    return { cursor, retained: false }
  }
  scope.examined(send)
  if (
    send.dispatch_state !== 'accepted' ||
    send.submitted_sequence === null ||
    send.submitted_sequence === undefined ||
    Number(send.effective_fence) !== fence
  ) {
    return { cursor, retained: false }
  }
  const after = Number(send.submitted_sequence)
  const cleared = scope.db
    .prepare(`SELECT 1 FROM journal_items INDEXED BY journal_items_context_clear
      WHERE session_id=? AND epoch=? AND hidden=0 AND context_clear=1 AND sequence>?
      LIMIT 1`)
    .get(...scope.prefix, after)
  if (cleared) {
    scope.examined(cleared)
    return { cursor, retained: false }
  }
  // Every new status row written after this send has a higher ordinal than its opener item.
  const opener = scope.db
    .prepare(`SELECT ordinal FROM journal_items
      WHERE session_id=? AND epoch=? AND item_id=?`)
    .get(...scope.prefix, String(send.item_id))
  const afterOrdinal = opener ? Number(scope.examined(opener).ordinal) : -1
  const statusRows = scope.db
    .prepare(`SELECT sequence,
        json_valid(payload_json) AS valid_json,
        CASE WHEN json_valid(payload_json)
          THEN json_extract(payload_json,'$.body.presentation') END AS presentation,
        CASE WHEN json_valid(payload_json)
          THEN json_type(payload_json,'$.body.contextClear') END AS context_clear_type
      FROM journal_items INDEXED BY journal_items_kind
      WHERE session_id=? AND epoch=? AND hidden=0 AND kind='status' AND ordinal>?
      ORDER BY ordinal DESC LIMIT ?`)
    .all(...scope.prefix, afterOrdinal, SEND_CONTEXT_RETAINED_STATUS_ROW_CAP + 1)
  if (statusRows.length > SEND_CONTEXT_RETAINED_STATUS_ROW_CAP) {
    return { cursor, retained: false }
  }
  for (const row of statusRows) {
    scope.examined(row)
    if (
      Number(row.sequence) > after &&
      (Number(row.valid_json) !== 1 ||
        row.presentation === 'compaction' ||
        row.context_clear_type !== null)
    ) {
      return { cursor, retained: false }
    }
  }
  return { cursor, retained: true }
}
