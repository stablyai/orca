import { selectJournalEligibleQueueCard } from '../input-order/journal-domain-input-eligibility'
import type { JournalSqlScope } from '../chat-reads/journal-sql-scope'
import type { JournalAutomaticSelection } from '../journal-automatic-submission'
import type { JournalSqlQueueFacts } from '../store/journal-sql-queued-messages'

/** Current work and ordered cards are decided at the same fixed edit-hold instant. */
export function selectJournalAutomaticSubmission(
  scope: JournalSqlScope,
  selection: JournalAutomaticSelection,
  now: number,
  facts: JournalSqlQueueFacts
) {
  const child = selection.child
  return selectJournalEligibleQueueCard(
    scope,
    selection.authority,
    now,
    facts,
    true,
    undefined,
    Boolean(
      child?.ready &&
      !child.closing &&
      !child.stopping &&
      selection.authority.child?.fence === child.fence
    ),
    selection.mailJoinsTurn,
    selection.picks,
    selection.takesSendNow === true,
    selection.queueBoundary
  )
}
