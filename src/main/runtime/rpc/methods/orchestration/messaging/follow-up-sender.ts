import { parseOrcaSessionAddress } from '../../../../../../shared/agent-session/identity/orca-session-address'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import {
  mailboxAddressOf,
  peerCoordinatorAddress,
  peerCoordinatorCaller,
  runCoordinatorKey,
  type OrchestrationEntryCaller
} from '../../../../orchestration/addressing/orchestration-caller-identity'
import { resolveOrcaSessionParty } from '../../../../orchestration/addressing/orchestration-party'
import { readStructuredAgentSessionRecord } from '../../../../orchestration/terminal-authority/structured-sessions/structured-worker-authority'

type UnreadMail = { id: string; from_handle: string; run_id: string; thread_id: string | null }

/** Who continues a settled worker for its unread mail; a question's answer the Run sent continues as
 *  whoever coordinates the Run now, even behind an older `run:` notice, which is no coordinator's mail. */
export function followUpSender(
  db: OrchestrationDb,
  unread: readonly UnreadMail[]
): { from: string; caller: OrchestrationEntryCaller | undefined } {
  const answer = unread.find((message) => recordedRunAnswer(db, message))
  const message = answer ?? unread[0]
  const run = answer && db.getRun(answer.run_id)
  const from = (run && mailboxAddressOf(runCoordinatorKey(run))) || message.from_handle
  return { from, caller: senderCaller(db, { ...message, from_handle: from }) }
}

function recordedRunAnswer(db: OrchestrationDb, message: UnreadMail): boolean {
  return (
    message.from_handle === `run:${message.run_id}` &&
    message.thread_id !== null &&
    db.getQuestion(message.thread_id)?.answer_message_id === message.id
  )
}
/** The sender continues as itself: a session as its session, a paired Orca as the coordinator of its Run. */
function senderCaller(
  db: OrchestrationDb,
  message: UnreadMail
): OrchestrationEntryCaller | undefined {
  const peerRun = db.getPeerRun(message.run_id)
  if (peerRun && message.from_handle === peerCoordinatorAddress(peerRun.conversation_id)) {
    return peerCoordinatorCaller(peerRun)
  }
  const from = message.from_handle
  const sessionId = parseOrcaSessionAddress(from)
  const record = sessionId ? readStructuredAgentSessionRecord(sessionId) : null
  return sessionId && record
    ? {
        ...resolveOrcaSessionParty(sessionId, db),
        sessionId,
        workspaceId: record.location.workspaceId
      }
    : undefined
}
