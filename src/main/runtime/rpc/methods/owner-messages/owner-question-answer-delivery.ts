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
import { askingChatEnded } from '../../../orchestration/owner-answers/owner-answer-askers'
import { questionAnswerNotice } from '../../../orchestration/db/owner-messages/owner-answer-reveal'
import type { OwnerMessageAuthor } from '../../../orchestration/db/owner-messages/owner-message-store'
import { resolveBareOrchestrationRecipient } from '../orchestration/messaging/recipient-routing'
import type { OrchestrationDb } from '../../../orchestration/db/orchestration-db'
import { OrchestrationError } from '../../../orchestration/orchestration-error'
import { runLifecycleWriteTransaction } from '../../../orchestration/db/lifecycle-write-transaction-runner'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import { AGENT_PROCESS_MARK_PREFIX } from '../../../orchestration/terminal-authority/asking-agent-confirmation'
import { handTypedAgentStillRuns } from './hand-typed-agent-caller'

function chatIsReachable(runtime: OrcaRuntimeService, sessionId: string): boolean {
  const store = readAgentSessionRecordStore()
  const found = store ? lookupOrcaAgentSession(store, sessionId) : undefined
  if (!store || found?.kind !== 'found') {
    return false
  }
  return (
    structuredSessionMailReach(
      store,
      found.record,
      runtime.parts.orchestration.getOrchestrationDb()
    ).kind === 'reachable'
  )
}

/** The handle of the agent that asked, if it still runs and is still that agent: a terminal agent by the
 *  launch it proved when it asked, a chat by its Orca session. */
export function askerHandleOf(
  runtime: OrcaRuntimeService,
  asker: Pick<
    OwnerMessageAuthor,
    'paneKey' | 'orcaSessionId' | 'processIncarnation' | 'launchTokenHash'
  >
): string | null {
  if (asker.paneKey && asker.processIncarnation && asker.launchTokenHash) {
    return runtime.parts.orchestration.orchestrationCallerVerifier.confirmAgent(
      asker.paneKey,
      { processIncarnation: asker.processIncarnation, launchTokenHash: asker.launchTokenHash },
      (paneKey) => runtime.parts.records.getTerminalHandleForPaneKey(paneKey)
    )
  }
  const sessionId = asker.orcaSessionId
  // A chat cleared since it asked is a new conversation, as a new launch in a pane is a new agent.
  return sessionId &&
    isOrcaSessionId(sessionId) &&
    askingChatEnded(sessionId) === false &&
    chatIsReachable(runtime, sessionId)
    ? formatOrcaSessionAddress(sessionId)
    : null
}

function askerUnavailable(question: OwnerMessage): OrchestrationError {
  return new OrchestrationError(
    'asker_unavailable',
    `The agent that asked "${question.title}" is not running here any more, or is no longer the same agent, so it cannot receive the answer. The question stays open.`,
    { effectsApplied: false }
  )
}

function askerHandle(runtime: OrcaRuntimeService, question: OwnerMessage): string {
  const handle = askerHandleOf(runtime, {
    ...runtime.parts.orchestration.getOrchestrationDb().ownerMessages.askerOf(question.id),
    paneKey: question.paneKey,
    orcaSessionId: question.orcaSessionId
  })
  if (handle) {
    return handle
  }
  throw askerUnavailable(question)
}

/** An asker proved by its agent process is still that process in its terminal; the terminal alone, which
 *  outlives its agent, is not enough to send it the answer. Others are checked as the answer is recorded.
 *  True when it is such an asker. */
export async function confirmProcessAsker(
  runtime: OrcaRuntimeService,
  question: OwnerMessage
): Promise<boolean> {
  const { processIncarnation, launchTokenHash } = runtime.parts.orchestration
    .getOrchestrationDb()
    .ownerMessages.askerOf(question.id)
  if (
    question.state !== 'open' ||
    !question.paneKey ||
    !processIncarnation ||
    !launchTokenHash?.startsWith(AGENT_PROCESS_MARK_PREFIX)
  ) {
    return false
  }
  const asker = { paneKey: question.paneKey, processIncarnation, agentMark: launchTokenHash }
  if (!(await handTypedAgentStillRuns(runtime, asker))) {
    throw askerUnavailable(question)
  }
  return true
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
  const db = runtime.parts.orchestration.getOrchestrationDb()
  // Ahead of the recipient: an owner who read an old wording needs that said, whoever could hear it.
  if (existing.state === 'open' && existing.revision !== revision) {
    throw questionChanged(existing)
  }
  // An asker that cannot hear leaves the question open; a settled one needs no recipient.
  const mailbox =
    existing.state === 'open' ? mailboxOf(runtime, db, askerHandle(runtime, existing)) : null
  const mailId = mailbox ? questionAnswerMailId(existing.id) : null
  const answered = runLifecycleWriteTransaction(db.db, 'answer_question', () => {
    const result = db.ownerQuestionAnswers.answer(existing.id, text, revision, mailId)
    if (result.first && mailbox && mailId) {
      db.messages.insertMessage({
        id: mailId,
        from: QUESTION_MAIL_SENDER,
        to: mailbox.to,
        runId: mailbox.runId,
        type: 'status',
        subject: `Answer: ${existing.title}`,
        // Never the answer itself: any reader of this mailbox sees the mail; the asker sees the answer.
        body: questionAnswerNotice(existing.id),
        payload: JSON.stringify({ questionId: existing.id }),
        orcaAuthored: 'question-answer'
      })
    }
    return result
  })
  if (answered.first && mailbox) {
    runtime.parts.mail.notifyMessageArrived(mailbox.to, 'status')
  }
  return answered
}
