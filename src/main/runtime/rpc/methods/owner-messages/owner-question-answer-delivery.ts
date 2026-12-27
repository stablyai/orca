// An owner's answer, mailed to the agent launch that asked, in the same write that records it: the
// question is answered only if its mail is stored, and a retry never mails twice.
import {
  formatOrcaSessionAddress,
  isOrcaSessionId
} from '#shared/agent-session/identity/orca-session-address'
import { QUESTION_MAIL_SENDER, type OwnerMessage } from '#shared/owner-messages/owner-message'
import { readAgentSessionRecordStore } from '../../../orchestration/addressing/session-lineage/structured-session-lineage'
import {
  lookupOrcaAgentSession,
  structuredSessionMailReach
} from '../../../orchestration/mailbox/routing/structured-session-mail-address'
import { questionAnswerMailId } from '../../../orchestration/db/owner-messages/owner-answer-withdrawal'
import { questionChanged } from '../../../orchestration/db/owner-messages/owner-question-answers'
import { resolveBareOrchestrationRecipient } from '../orchestration/messaging/recipient-routing'
import type { OrchestrationDb } from '../../../orchestration/db/orchestration-db'
import { OrchestrationError } from '../../../orchestration/orchestration-error'
import { runLifecycleWriteTransaction } from '../../../orchestration/db/lifecycle-write-transaction-runner'
import type { OrcaRuntimeService } from '../../../orca-runtime'

function chatIsReachable(runtime: OrcaRuntimeService, sessionId: string): boolean {
  const store = readAgentSessionRecordStore()
  const found = store ? lookupOrcaAgentSession(store, sessionId) : undefined
  if (!store || found?.kind !== 'found') {
    return false
  }
  return (
    structuredSessionMailReach(store, found.record, runtime.getOrchestrationDb()).kind ===
    'reachable'
  )
}

/** The handle of the agent that asked, if it still runs and is still that agent: its terminal agent as
 *  proved when it asked, else its chat. */
function askerHandle(runtime: OrcaRuntimeService, question: OwnerMessage): string {
  const db = runtime.getOrchestrationDb()
  const identity = db.ownerMessages.askerOf(question.id)
  const terminal =
    question.paneKey && identity.processIncarnation
      ? runtime.parts.orchestration.orchestrationCallerVerifier.confirmAgent(
          question.paneKey,
          {
            processIncarnation: identity.processIncarnation,
            launchTokenHash: identity.launchTokenHash
          },
          (paneKey) => runtime.getTerminalHandleForPaneKey(paneKey)
        )
      : null
  if (terminal) {
    return terminal
  }
  const sessionId = question.orcaSessionId
  if (sessionId && isOrcaSessionId(sessionId) && chatIsReachable(runtime, sessionId)) {
    return formatOrcaSessionAddress(sessionId)
  }
  throw new OrchestrationError(
    'asker_unavailable',
    `The agent that asked "${question.title}" is not running here any more, or is no longer the same agent, so it cannot receive the answer. The question stays open.`,
    { effectsApplied: false }
  )
}

/** The mailbox the asker reads, as for any sender's mail to it; a Run coordinator's is its Run's. */
function mailboxOf(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  handle: string
): { to: string; runId: string | undefined } {
  const found = resolveBareOrchestrationRecipient({ runtime, db, handle, currentOwnersOnly: true })
  return found.ok ? { to: found.to, runId: found.runId } : { to: handle, runId: undefined }
}

/** Records the answer and its mail together; `first` is false when the same answer was already recorded. */
export function answerQuestionAndMailAsker(
  runtime: OrcaRuntimeService,
  existing: OwnerMessage,
  text: string,
  revision: number
): { question: OwnerMessage; first: boolean } {
  const db = runtime.getOrchestrationDb()
  // Ahead of the recipient: an owner who read an old wording needs that said, whoever could hear it.
  if (existing.state === 'open' && existing.revision !== revision) {
    throw questionChanged(existing)
  }
  // An asker that cannot hear leaves the question open; a settled one needs no recipient.
  const mailbox =
    existing.state === 'open' ? mailboxOf(runtime, db, askerHandle(runtime, existing)) : null
  const answered = runLifecycleWriteTransaction(db.db, 'answer_question', () => {
    const result = db.ownerQuestionAnswers.answer(existing.id, text, revision)
    if (result.first && mailbox) {
      db.messages.insertMessage({
        id: questionAnswerMailId(existing.id),
        from: QUESTION_MAIL_SENDER,
        to: mailbox.to,
        runId: mailbox.runId,
        type: 'status',
        subject: `Answer: ${existing.title}`,
        body: `${text}\n\nOnce you have recorded this answer, run \`orca question remove ${existing.id}\`.`,
        payload: JSON.stringify({ questionId: existing.id }),
        orcaAuthored: 'question-answer'
      })
    }
    return result
  })
  if (answered.first && mailbox) {
    runtime.notifyMessageArrived(mailbox.to, 'status')
  }
  return answered
}
