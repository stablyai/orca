// An owner's answer, mailed to the session that asked, in the same write that records it: the
// question answers only if its mail is stored, and a retry never mails twice.
import {
  formatOrcaSessionAddress,
  isOrcaSessionId
} from '../../../../../shared/agent-session/identity/orca-session-address'
import {
  QUESTION_MAIL_SENDER,
  type QuestionEntry
} from '../../../../../shared/owner-inbox/owner-inbox-entry'
import { readAgentSessionRecordStore } from '../../../orchestration/addressing/session-lineage/structured-session-lineage'
import {
  lookupOrcaAgentSession,
  structuredSessionMailReach
} from '../../../orchestration/mailbox/routing/structured-session-mail-address'
import { questionAnswerMailId } from '../../../orchestration/db/owner-inbox/owner-inbox-answer-withdrawal'
import { questionChanged } from '../../../orchestration/db/owner-inbox/owner-inbox-question-changed'
import { resolveBareOrchestrationRecipient } from '../orchestration/messaging/recipient-routing'
import type { OrchestrationDb } from '../../../orchestration/db/orchestration-db'
import { OrchestrationError } from '../../../orchestration/orchestration-error'
import { runLifecycleWriteTransaction } from '../../../orchestration/db/lifecycle-write-transaction-runner'
import type { OrcaRuntimeService } from '../../../orca-runtime'

const NO_EFFECTS = { effectsApplied: false } as const

function chatIsReachable(runtime: OrcaRuntimeService, sessionId: string): boolean {
  const store = readAgentSessionRecordStore()
  const found = store ? lookupOrcaAgentSession(store, sessionId) : undefined
  if (!store || found?.kind !== 'found') {
    return false
  }
  const reach = structuredSessionMailReach(store, found.record, runtime.getOrchestrationDb())
  return reach.kind === 'reachable'
}

/** The mailbox of the agent that asked, if it is still that agent and running: its terminal agent as
 *  proved when it asked, else its chat. */
function recipientOf(
  runtime: OrcaRuntimeService,
  entry: QuestionEntry,
  identity: { processIncarnation: string | null; launchTokenHash: string | null }
): string {
  const terminal =
    entry.paneKey && identity.processIncarnation
      ? runtime.confirmOrchestrationCompatibilityAgent(entry.paneKey, {
          processIncarnation: identity.processIncarnation,
          launchTokenHash: identity.launchTokenHash
        })
      : null
  if (terminal) {
    return terminal
  }
  const sessionId = entry.orcaSessionId
  if (sessionId && isOrcaSessionId(sessionId) && chatIsReachable(runtime, sessionId)) {
    return formatOrcaSessionAddress(sessionId)
  }
  throw new OrchestrationError(
    'asker_unavailable',
    `The agent that asked "${entry.title}" is not running here any more, or is no longer the same agent, so it cannot receive the answer. The question stays open.`,
    NO_EFFECTS
  )
}

/** The mailbox the asker reads, as for any sender's mail to it; a Run coordinator's is its Run's. */
function mailboxOf(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  handle: string
): { to: string; runId: string | undefined } {
  const found = resolveBareOrchestrationRecipient({
    runtime,
    db,
    handle,
    keepLegacyAttachedRouting: true,
    currentOwnersOnly: true
  })
  return found.ok ? { to: found.to, runId: found.runId } : { to: handle, runId: undefined }
}

function answerBody(entry: QuestionEntry, text: string): string {
  return `${text}\n\nOnce you have recorded this answer, run \`orca question remove ${entry.id}\`.`
}

/** Records the answer and its mail together; false when the same answer was already recorded. */
export function answerQuestionAndMailAsker(
  runtime: OrcaRuntimeService,
  existing: QuestionEntry,
  text: string,
  revision: number
): { entry: QuestionEntry; first: boolean } {
  const db = runtime.getOrchestrationDb()
  // Ahead of the recipient: an owner who read an old wording needs that said, whoever could hear it.
  if (existing.state === 'open' && existing.revision !== revision) {
    throw questionChanged(existing)
  }
  // Before the claim: an asker that cannot hear leaves the question open. A settled question needs no
  // recipient: the store says whether the same answer is a retry or a conflict.
  const mailbox =
    existing.state === 'open'
      ? mailboxOf(
          runtime,
          db,
          recipientOf(runtime, existing, db.getOwnerInboxAskerIdentity(existing.id))
        )
      : null
  const answered = runLifecycleWriteTransaction(db.db, 'answer_question', () => {
    const result = db.answerOwnerInboxQuestion(existing.id, text, revision)
    if (result.first && mailbox) {
      db.insertMessage({
        id: questionAnswerMailId(existing.id),
        from: QUESTION_MAIL_SENDER,
        to: mailbox.to,
        runId: mailbox.runId,
        type: 'status',
        subject: `Answer: ${existing.title}`,
        body: answerBody(existing, text),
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
