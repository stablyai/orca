import { refusedUsageLimitContinue } from '../../../../shared/native-chat/transcript/continuation/native-chat-orca-stop-cut'
import { isStructuredAgentSessionNonRequestRow } from '../../../../shared/agent-session/requests/structured-agent-session-latest-request'
import { agentJournalSubmissionReturnedToCard } from '../../../../shared/agent-session/requests/agent-session-queued-submission'
import { isJournalSqlNoWorkWakeTurn } from '../status/journal-sql-wake-turn'
import type { JournalSqlStatusContext } from '../status/journal-sql-status-context'
import type { JournalStatusItem } from '../status/journal-status-items'

/** Rows every request-boundary scan looks past: non-request rows, refused sends their queued
 *  card took back, steers answered inside a turn, and wake turns the agent did no work in.
 *  `standing` also looks past sends nobody has answered; a restart turns pending into unknown. */
export function isJournalSqlSkippedRequestRow(
  state: JournalSqlStatusContext,
  item: JournalStatusItem['item'],
  commands: Pick<ReadonlySet<string>, 'has'>,
  standing = false
): boolean {
  if (isStructuredAgentSessionNonRequestRow(item, commands)) {
    return true
  }
  if (item.body.kind !== 'message' || item.body.role !== 'user') {
    return isJournalSqlNoWorkWakeTurn(state.scope, item)
  }
  const send = state.inputForItem(item.itemId)
  return (
    send !== undefined &&
    (agentJournalSubmissionReturnedToCard(send) ||
      send.answeredInTurn?.via === 'steer' ||
      refusedUsageLimitContinue(send) ||
      (standing && (send.dispatchState === 'pending' || send.dispatchState === 'unknown')))
  )
}
