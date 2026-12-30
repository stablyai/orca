import { parseOrcaSessionAddress } from '#shared/agent-session/identity/orca-session-address'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import { answerContinuesWorker } from '../../../../orchestration/db/dispatch-context/answered-worker-continuation'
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
  sequence: number
  from_handle: string
  run_id: string
  thread_id: string | null
  reply_to?: string | null
}

type FollowUpSender = {
  from: string
  caller: OrchestrationEntryCaller | undefined
  /** The Dispatch whose question the Run's answer continues; absent for any other mail. */
  answersDispatch?: string
}

/** Who continues a settled worker for its unread mail; a question's answer the Run's current consumer
 *  recorded continues as whoever coordinates the Run now, since `run:` is no coordinator's mailbox. */
export function followUpSender(
  db: OrchestrationDb,
  unread: readonly UnreadMail[],
  latestDispatchId: string
): FollowUpSender {
  for (const message of unread) {
    const answersDispatch = dispatchAnsweredByRun(db, message)
    if (answersDispatch && answerContinuesWorker(db, latestDispatchId, answersDispatch)) {
      const run = db.runs.getRun(message.run_id)
      const from = run ? mailboxAddressOf(runCoordinatorKey(run)) : null
      return from
        ? { from, caller: senderCaller(db, { ...message, from_handle: from }), answersDispatch }
        : oldestMailSender(db, unread)
    }
  }
  return oldestMailSender(db, unread)
}

/** The oldest mail's sender continues the worker as itself, as for any other mail. */
export function oldestMailSender(
  db: OrchestrationDb,
  unread: readonly UnreadMail[]
): FollowUpSender {
  return { from: unread[0].from_handle, caller: senderCaller(db, unread[0]) }
}

// Only the recorded answer and replies after it passed the consumer check; a plain reply from `run:`
// (or Orca's own unanswered-question notice, always before the answer) carries no proof its writer coordinates the Run.
function dispatchAnsweredByRun(db: OrchestrationDb, message: UnreadMail): string | undefined {
  if (message.from_handle !== `run:${message.run_id}` || !message.reply_to) {
    return undefined
  }
  const question = db.questions.getQuestion(message.reply_to)
  const answer = question?.answer_message_id
    ? db.inbox.getMessageById(question.answer_message_id)
    : undefined
  return answer && message.sequence >= answer.sequence ? question?.dispatch_id : undefined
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
