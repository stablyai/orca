/** A worker's `ask` its coordinator stopped without answering, or that no one will read: the
 *  worker is told on the route an answer takes, so its stop reporting resumes. */

import type { RuntimeKey } from '../../../../construction/runtime-key'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import type { RuntimeOrchestrationPart } from '../../../../orchestration/runtime-orchestration-part'
import type { AgentMailPart } from '../../../../orchestration/mailbox/agent-mail-part'
import type { AgentResumePart } from '../../../../agent-session/lifecycle/agent-resume-part'
import type { QuestionNoticeWriter } from '../../../../orchestration/mailbox/questions/question-reconcile'
import { encodeFederatedControlMessage } from '../../../../orchestration/legacy-remote/federation-control-message'
import { deliverQuestionAnswer } from '../../../../orchestration/mailbox/questions/question-answer-delivery'
import { armStrandedDispatchMailCheck } from './send-delivery-hold'
import { fromQuestionHolderSql } from '../../../../orchestration/db/runs/run-coordinator-orca-session'
import { ORCHESTRATION_FEDERATION_CONTROL_MAIL_PROTOCOL_VERSION } from '../../../../../../shared/orchestration/orchestration-runtime-capabilities'

// An ask is held only by mail to the asker threaded to that question, here or relayed to a paired
// computer, from its Run's current coordinator or the worker it was asked of. That worker's hold counts
// only while its own question is open, whose answer or notice wakes it; else both could rest for ever
// with no one told. A reply ends the hold, as does the Run losing that coordinator or that worker's
// Dispatch ending (the asker is told then); a waiting ask still returns at its timeout, left pending.
// A `question` back never holds: an asker waiting in `ask --wait` can't read it until told.
const QUESTION_HOLDS = `SELECT 1 FROM question_threads q
  JOIN messages asked ON asked.id = q.message_id
  WHERE q.message_id = ?1 AND (
    asked.to_handle NOT LIKE 'dispatch:%' OR EXISTS (SELECT 1 FROM question_threads up
      WHERE up.dispatch_id = substr(asked.to_handle, ${'dispatch:'.length + 1})
        AND up.status = 'pending' AND up.told IS NULL)
  ) AND (
    EXISTS (SELECT 1 FROM messages sent
      WHERE sent.thread_id = q.message_id AND sent.to_handle = 'dispatch:' || q.dispatch_id
        AND sent.type <> 'question' AND ${fromQuestionHolderSql('sent.from_handle', 'sent.id')})
    OR EXISTS (SELECT 1 FROM federation_relay_items sent
      WHERE sent.dispatch_id = q.dispatch_id AND sent.direction = 'to_worker'
        AND sent.kind = 'control_message' AND json_valid(sent.payload)
        AND json_extract(sent.payload, '$.threadId') = q.message_id
        AND json_extract(sent.payload, '$.type') <> 'question'
        AND ${fromQuestionHolderSql("json_extract(sent.payload, '$.from')")}))`

export function workerAskNoticeText(runId: string, why: string): string {
  if (why === 'withdrawn') {
    return 'Your question was removed before your coordinator read it. Decide it yourself and say what you chose when you report.'
  }
  return why === 'no-reader'
    ? `No one coordinates Run ${runId} now, so no one will read your question. Decide it yourself and say what you chose when you report.`
    : 'Your coordinator stopped without answering your question and has no worker running for it. Decide it yourself and say what you chose when you report. If an answer comes later, it still reaches you.'
}

export function workerAskNotices(
  runtime: RuntimeKey &
    Pick<OrcaRuntimeService, 'notifyMessageWaiters'> & {
      parts: {
        orchestration: Pick<
          RuntimeOrchestrationPart,
          | 'getOrchestrationDb'
          | 'ensureOrchestrationFederationRelay'
          | 'getTerminalOrchestrationCliTarget'
        >
        mail: Pick<
          AgentMailPart,
          | 'notifyMessageArrived'
          | 'hasMessageWaiterFor'
          | 'readTerminalMailHold'
          | 'waitForMailHoldVerdict'
        >
        resume: Pick<AgentResumePart, 'readSleepingMailHold'>
      }
    },
  taker: string
): QuestionNoticeWriter {
  const db = runtime.parts.orchestration.getOrchestrationDb()
  const dropped = taker.startsWith('dropped:') ? taker.slice('dropped:'.length) : null
  return ({ messageId }) => {
    const question = db.questions.getQuestionRaw(messageId)
    if (question?.status !== 'pending' || question.told !== null) {
      return 'told'
    }
    if (dropped === null && db.db.prepare(QUESTION_HOLDS).get(messageId)) {
      return 'held'
    }
    db.db
      .prepare('UPDATE question_threads SET told = ? WHERE message_id = ?')
      .run(dropped === null ? 'unanswered' : 'dropped', messageId)
    const body = workerAskNoticeText(question.run_id, dropped ?? 'unanswered')
    const notice = {
      from: `run:${question.run_id}`,
      subject: 'Re: Question',
      body,
      threadId: messageId
    }
    const federated = db.federatedDispatches.getFederatedDispatch(question.dispatch_id)
    if (federated) {
      // As coordinator mail to a paired worker goes; a worker too old to take it isn't told.
      if (federated.protocol_version >= ORCHESTRATION_FEDERATION_CONTROL_MAIL_PROTOCOL_VERSION) {
        db.relayQueue.enqueueFederationRelay({
          dispatchId: question.dispatch_id,
          direction: 'to_worker',
          kind: 'control_message',
          payload: encodeFederatedControlMessage({
            ...notice,
            type: 'status',
            priority: 'normal',
            payload: null
          })
        })
        queueMicrotask(() =>
          runtime.parts.orchestration.ensureOrchestrationFederationRelay(question.run_id)
        )
      }
      return 'told'
    }
    const inserted = db.messages.insertMessage({
      ...notice,
      replyTo: messageId,
      to: `dispatch:${question.dispatch_id}`,
      runId: question.run_id
    })
    // After the write commits: a waiting `ask` takes it, else it's mail that wakes the worker.
    queueMicrotask(() => {
      if (!deliverQuestionAnswer(runtime, question)) {
        armStrandedDispatchMailCheck(runtime, `dispatch:${question.dispatch_id}`, inserted.id)
      }
    })
    return 'told'
  }
}
