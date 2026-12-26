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

/** Who continues a settled worker for its unread mail; a question's answer the Run's current consumer
 *  recorded continues as whoever coordinates the Run now, since `run:` is no coordinator's mailbox. */
export function followUpSender(
  db: OrchestrationDb,
  unread: readonly UnreadMail[]
): { from: string; caller: OrchestrationEntryCaller | undefined } {
  const answer = unread.find((message) => recordedRunAnswer(db, message))
  const run = answer && db.runs.getRun(answer.run_id)
  const coordinator = run ? mailboxAddressOf(runCoordinatorKey(run)) : null
  if (!coordinator || !answer) {
    return oldestMailSender(db, unread)
  }
  return { from: coordinator, caller: senderCaller(db, { ...answer, from_handle: coordinator }) }
}

/** The oldest mail's sender continues the worker as itself, as for any other mail. */
export function oldestMailSender(
  db: OrchestrationDb,
  unread: readonly UnreadMail[]
): { from: string; caller: OrchestrationEntryCaller | undefined } {
  return { from: unread[0].from_handle, caller: senderCaller(db, unread[0]) }
}

// Only the recorded answer passed the consumer check; a plain reply from `run:` (or Orca's own
// unanswered-question notice) carries no proof its writer coordinates the Run.
function recordedRunAnswer(db: OrchestrationDb, message: UnreadMail): boolean {
  return (
    message.from_handle === `run:${message.run_id}` &&
    !!message.reply_to &&
    db.questions.getQuestion(message.reply_to)?.answer_message_id === message.id
  )
}

/** The sender continues as itself: a session as its session, a paired Orca as the coordinator of its Run. */
function senderCaller(
  db: OrchestrationDb,
  message: UnreadMail
): OrchestrationEntryCaller | undefined {
  const peerRun = db.peerRuns.getPeerRun(message.run_id)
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
