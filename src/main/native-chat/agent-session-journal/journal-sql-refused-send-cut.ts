// A send its agent never took because the agent could not start.
import { readAgentSessionFailureFact } from '../../../shared/agent-session/failures/agent-session-failure'
import { agentFallbackFailureTrigger } from '../../../shared/agent-session/failures/agent-fallback-failure-trigger'
import { agentJournalSubmissionKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import { agentSubmissionNeverHandedOver } from '../../../shared/agent-session/requests/agent-did-not-start'
import type { JournalSqlStatusContext } from './status/journal-sql-status-context'
import { readJournalSqlRequestStatus } from './status/journal-sql-status-requests'
import type { HostUnresponsiveCut } from './journal-sql-unresponsive-cut'

/** The chat's latest request, when it is this refused send, never handed to its agent, refused because
 *  the agent could not start. A sign-in refusal or any other refusal is not one. */
export function readJournalSqlRefusedSendCut(
  state: JournalSqlStatusContext,
  clientMessageId: string
): HostUnresponsiveCut | null {
  const itemId = agentJournalSubmissionKey(clientMessageId)
  const latest = readJournalSqlRequestStatus(state).latestRequest
  if (latest?.kind !== 'refused-send' || latest.id !== itemId) {
    return null
  }
  const submission = state.statusInputs().find((entry) => entry.clientMessageId === clientMessageId)
  if (!submission || !agentSubmissionNeverHandedOver(submission)) {
    return null
  }
  const trigger = agentFallbackFailureTrigger(
    readAgentSessionFailureFact(submission.rejection)?.kind
  )
  if (trigger !== 'start-failed') {
    return null
  }
  const input = state.inputForItem(itemId)
  const picked =
    input?.origin === 'client' &&
    input.targetSelection !== undefined &&
    input.defaultTarget !== true
  return {
    turnItemId: itemId,
    chain: 0,
    unresponsive: trigger,
    refusedSend: clientMessageId,
    ...(picked ? { explicitPick: true as const } : {}),
    fence: submission.fence,
    turnEndedAt: submission.resolvedAt ?? submission.submittedAt
  }
}
