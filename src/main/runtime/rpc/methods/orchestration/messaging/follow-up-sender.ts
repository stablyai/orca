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

type UnreadMail = {
  id: string
  from_handle: string
  run_id: string
  thread_id: string | null
  reply_to?: string | null
}

/** Who continues a settled worker for its unread mail; a reply the Run sent (a question's recorded answer, or a
 *  reply to other mail) continues as whoever coordinates the Run now, since `run:` is no coordinator's mailbox. */
export function followUpSender(
  db: OrchestrationDb,
  unread: readonly UnreadMail[]
): { from: string; caller: OrchestrationEntryCaller | undefined } {
  const reply = unread.find((message) => coordinatorReplyFromRun(db, message))
  const message = reply ?? unread[0]
  const run = reply && db.getRun(reply.run_id)
  const from = (run && mailboxAddressOf(runCoordinatorKey(run))) || message.from_handle
  return { from, caller: senderCaller(db, { ...message, from_handle: from }) }
}

// Orca's own notice on an unanswered question also replies to it from `run:`, but is not its recorded answer.
function coordinatorReplyFromRun(db: OrchestrationDb, message: UnreadMail): boolean {
  if (message.from_handle !== `run:${message.run_id}` || !message.reply_to) {
    return false
  }
  const question = db.getQuestion(message.reply_to)
  return !question || question.answer_message_id === message.id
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
