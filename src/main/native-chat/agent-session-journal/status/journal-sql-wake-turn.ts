import { unsentContinueTag } from '../../agent-session-wire/recovery/structured-agent-session-usage-limit-chain'
import { readAgentJournalTurn } from '#shared/agent-session/lifecycle/records/agent-session-turn-record'
import { isStructuredAgentSessionWakeTurn } from '#shared/agent-session/requests/structured-agent-session-wake-turn'
import type { AgentJournalRenderItem } from '#shared/agent-session/journal/agent-session-journal-types'
import { refusedUsageLimitContinue } from '#shared/native-chat/transcript/continuation/native-chat-orca-stop-cut'
import { agentJournalSubmissionReturnedToCard } from '#shared/agent-session/requests/agent-session-queued-submission'
import {
  consumeJournalCutRow,
  type JournalCutRowBudget
} from '../continuation/journal-sql-continuation-boundary'
import { journalDomainInputForItem } from './journal-domain-status-inputs'
import { hasJournalLookupIndex } from '../database/journal-sql-index-presence'
import { JOURNAL_USAGE_LIMIT_STATUS_FAILURE_SQL } from '../database/journal-submission-window-indexes'
import type { JournalSqlScope } from '../chat-reads/journal-sql-scope'

/** Reports answer the task, but their prose still counts for the quiet-answer check. */
export function isJournalSqlSkippedWakeTurn(
  { db, prefix }: { db: JournalSqlScope['db']; prefix: readonly [string, string] },
  item: Pick<AgentJournalRenderItem, 'itemId' | 'body'>,
  skipReports?: () => boolean
): boolean {
  const turn = readAgentJournalTurn(item.body)
  if (!isStructuredAgentSessionWakeTurn(item.itemId, turn)) {
    return false
  }
  if (turn?.originCallIds?.length && skipReports?.()) {
    return true
  }
  // Same rule as isStructuredAgentSessionWakeNoticeRow, on the indexed columns.
  return !db
    .prepare(
      `SELECT 1 FROM journal_items INDEXED BY journal_items_stop_turn
       WHERE session_id=? AND epoch=? AND turn_item_id=? AND hidden=0
         AND NOT (kind='message' AND message_role='system') LIMIT 1`
    )
    .get(...prefix, item.itemId)
}

/** Probe once per scan, only on reaching a report. A steer into a report is also a new request. */
export function journalSqlReportCheck(
  scope: JournalSqlScope,
  floor = 0,
  excludedPrompts?: ReadonlySet<string>,
  budget?: JournalCutRowBudget
) {
  let skip: boolean | undefined
  return () => (skip ??= hasLimitSinceRequest(scope, floor, excludedPrompts, budget))
}

function hasLimitSinceRequest(
  scope: JournalSqlScope,
  floor: number,
  excludedPrompts?: ReadonlySet<string>,
  budget?: JournalCutRowBudget
) {
  const { db, prefix } = scope
  const index = hasJournalLookupIndex(db, 'journal_items_usage_limit_status')
    ? 'journal_items_usage_limit_status'
    : 'journal_items_kind'
  // Skipping the report forces the boundary scan's next pull to return bounded.
  if (!consumeJournalCutRow(budget)) {
    return true
  }
  const limit = db
    .prepare(`SELECT sequence,sequence_index,ordinal FROM journal_items INDEXED BY ${index}
    WHERE session_id=? AND epoch=? AND hidden=0 AND root=1 AND kind='status'
      AND turn_item_id IS NOT NULL AND ${JOURNAL_USAGE_LIMIT_STATUS_FAILURE_SQL} AND sequence>?
    ORDER BY sequence DESC,sequence_index DESC,ordinal DESC LIMIT 1`)
    .get(...prefix, floor)
  if (!limit) {
    return false
  }
  let unsent = false
  for (const row of db
    .prepare(`SELECT item_id FROM journal_items INDEXED BY journal_items_status_prompt
    WHERE session_id=? AND epoch=? AND hidden=0 AND prompt=1
      AND (sequence,sequence_index,ordinal)>(?,?,?) LIMIT ?`)
    .iterate(
      ...prefix,
      limit.sequence,
      limit.sequence_index,
      limit.ordinal,
      budget?.remaining ?? -1
    )) {
    consumeJournalCutRow(budget)
    const id = String(row.item_id)
    if (excludedPrompts?.has(id)) {
      continue
    }
    const send = journalDomainInputForItem(scope, id)
    if (send && !unsent && unsentContinueTag(send)) {
      unsent = true
      continue
    }
    if (
      !send ||
      (!refusedUsageLimitContinue(send) && !agentJournalSubmissionReturnedToCard(send))
    ) {
      return false
    }
  }
  return true
}
