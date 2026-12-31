import type { AgentJournalSubmission } from '#shared/agent-session/journal/agent-session-journal-types'
import {
  refusedRestartContinuation,
  refusedUsageLimitContinue
} from '../../../../shared/native-chat/transcript/continuation/native-chat-orca-stop-cut'
import { isStructuredAgentSessionNonRequestRow } from '../../../../shared/agent-session/requests/structured-agent-session-latest-request'
import { agentJournalSubmissionReturnedToCard } from '../../../../shared/agent-session/requests/agent-session-queued-submission'
import { isJournalSqlSkippedWakeTurn } from '../status/journal-sql-wake-turn'
import type { JournalSqlStatusContext } from '../status/journal-sql-status-context'
import type { JournalStatusItem } from '../status/journal-status-items'

/** Rows every request-boundary scan looks past: non-request rows, refused sends their queued
 *  card took back, steers answered inside a turn, and empty wakes or background reports. */
export function isJournalSqlSkippedRequestRow(
  state: JournalSqlStatusContext,
  item: JournalStatusItem['item'],
  commands: Pick<ReadonlySet<string>, 'has'>,
  skipReports: () => boolean = () => true,
  onRefused?: (send: AgentJournalSubmission) => void,
  skipRefusedRestartContinuation = false
): boolean {
  if (isStructuredAgentSessionNonRequestRow(item, commands)) {
    return true
  }
  if (item.body.kind !== 'message' || item.body.role !== 'user') {
    return isJournalSqlSkippedWakeTurn(state.scope, item, skipReports)
  }
  const send = state.inputForItem(item.itemId)
  if (send && refusedUsageLimitContinue(send)) {
    onRefused?.(send)
    return true
  }
  if (skipRefusedRestartContinuation && send && refusedRestartContinuation(send, item.body)) {
    return true
  }
  return (
    send !== undefined &&
    (agentJournalSubmissionReturnedToCard(send) || send.answeredInTurn?.via === 'steer')
  )
}
