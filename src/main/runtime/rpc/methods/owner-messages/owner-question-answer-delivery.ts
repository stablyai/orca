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
import type { OwnerMessageAsker } from '../../../orchestration/db/owner-messages/owner-message-rows'
import { resolveBareOrchestrationRecipient } from '../orchestration/messaging/recipient-routing'
import type { OrchestrationDb } from '../../../orchestration/db/orchestration-db'
import { OrchestrationError } from '../../../orchestration/orchestration-error'
import { runLifecycleWriteTransaction } from '../../../orchestration/db/lifecycle-write-transaction-runner'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import { askerProcessRuns } from '../../../orchestration/owner-answers/asker-process-liveness'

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

/** A terminal agent's process, when it recorded one, is checked by `confirmProcessAsker`. */
export function askerHandleOf(
  runtime: OrcaRuntimeService,
  asker: Pick<
    OwnerMessageAsker,
    'paneKey' | 'orcaSessionId' | 'processIncarnation' | 'launchTokenHash' | 'process'
  >
): string | null {
  if (asker.paneKey && asker.processIncarnation && (asker.launchTokenHash || asker.process)) {
    return runtime.parts.orchestration.orchestrationCallerVerifier.confirmAgent(
      asker.paneKey,
      {
        processIncarnation: asker.processIncarnation,
        launchTokenHash: asker.launchTokenHash,
        process: asker.process
      },
      (paneKey) => runtime.parts.records.getTerminalHandleForPaneKey(paneKey)
    )
  }
  const sessionId = asker.orcaSessionId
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

/** The terminal outlives its agent, so an asker that recorded its process must still be that process. */
export async function confirmProcessAsker(
  runtime: OrcaRuntimeService,
  question: OwnerMessage
): Promise<void> {
  const { process } = runtime.parts.orchestration
    .getOrchestrationDb()
    .ownerMessages.askerOf(question.id)
  if (question.state === 'open' && process && (await askerProcessRuns(process)) !== true) {
    throw askerUnavailable(question)
  }
}

/** A Run coordinator's mailbox is its Run's. */
function mailboxOf(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  handle: string
): { to: string; runId: string | undefined } {
  const found = resolveBareOrchestrationRecipient({ runtime, db, handle, currentOwnersOnly: true })
  return found.ok ? { to: found.to, runId: found.runId } : { to: handle, runId: undefined }
}

/** `first` is false when the same answer was already recorded. */
export function answerQuestionAndMailAsker(
  runtime: OrcaRuntimeService,
  existing: OwnerMessage,
  text: string,
  revision: number
): { question: OwnerMessage; first: boolean } {
  const db = runtime.parts.orchestration.getOrchestrationDb()
  if (existing.state === 'open' && existing.revision !== revision) {
    throw questionChanged(existing)
  }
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
