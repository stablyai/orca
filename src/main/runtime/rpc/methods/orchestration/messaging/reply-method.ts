import { acceptedAnswerSender } from '../../../../orchestration/mailbox/senders/accepted-answer-sender'
import { resolveTerminalAgentRecipient, type TerminalAgentRecipient } from './session-recipient'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import type { MessageRow, QuestionRow } from '../../../../orchestration/db/orchestration-records'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import { resolveBareOrchestrationRecipient, resolveReplyRecipient } from './recipient-routing'
import { isOrcaSessionId } from '../../../../../../shared/agent-session/identity/orca-session-address'
import { ORCA_SESSION_ADDRESS_PREFIX } from '../../../../../../shared/agent-session/identity/orca-session-address-prefix'
import { defineOrchestrationMethod } from '../access/orchestration-method-access'
import {
  deliverQuestionAnswer,
  questionAnswerWaitHandle
} from '../../../../orchestration/mailbox/questions/question-answer-delivery'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'
import { orchestrationCallerIdentity } from '../runs/run-scope'
import {
  readMutationReplayNudge,
  stripMutationReplayNudge
} from '../../../orchestration/mutations/orchestration-mutation-receipt'
import { exposeMessage } from './mailbox-message-receipt'
import {
  recordReceiptBeforeNudge,
  recordReceiptForPostCommitNudge,
  replayMutationNudge
} from './mutation-replay-nudge'
import { botAnswerPayload, groupAnswerTurn } from './bot-request-outcome'
import {
  delegatedQuestionIdForMessage,
  handleDelegatedQuestionReply
} from './bot-delegated-question-reply'
import { botRequestRecord } from './bot-request-record'
import { joinsWorkersItMails } from '../../../../../bots/turns/bot-read-for'
import { prepareGroupMailBinding } from '../../../../../bots/groups/bot-group-peer-mail-binding'
import { runtimeBotGroups } from '../../../../../bots/groups/bot-group-runtime'
import { assertReplyDeliverable, resolveCheckedReplyRecipient } from './reply-follow-up'
import { replyAccess } from './reply-access'
import { replyToRemoteRunHome } from '../../../../orchestration/legacy-remote/reply-remote'
import { replyOverPeerMail } from './peer-mail-reply'
import { withAnswerNext } from '../receipt-next'
import { ReplyParams } from '../../../../../../shared/rpc-contract/orchestration/orchestration-params'
import {
  completionReportDispatchId,
  reportFollowUpAction
} from '../../../../orchestration/workers/reports/report-follow-up-action'
import {
  formatFinishedReportReplyRefusal,
  formatFinishedSenderReplyRefusal
} from '../../../../../../shared/orchestration/mailbox/orchestration-report-follow-up'
import { readMessageSenderDispatch } from '../../../../orchestration/db/messages/message-sender-dispatch'
import { sessionCallerOf } from '../../../../orchestration/addressing/orchestration-caller-identity'
import { orcaSessionIdOrHandle } from '../../../../orchestration/addressing/orchestration-party'
import { runLifecycleWriteTransaction } from '../../../../orchestration/db/lifecycle-write-transaction-runner'
import { replySubject } from '../../../../../../shared/orchestration/mailbox/reply-subject'
import {
  isLegacyAttachmentRefusal,
  legacyAttachmentError,
  legacyAttachmentRefusal,
  refuseLegacyAttachedRecipient
} from './legacy-attachment-recipient-refusal'
import { supersededReplyWarning } from './superseded-reply-warning'
import { withDeliveryHoldWarning } from './send-delivery-hold'
import { continueUnreadWorkerMail } from './settled-worker-follow-through'

export const ORCHESTRATION_REPLY_METHOD = defineOrchestrationMethod({
  name: 'orchestration.reply',
  permission: 'workspace',
  share: 'not-shared',
  callers: { phone: 'refused', teammate: 'refused' },
  params: ReplyParams,
  access: {
    kind: 'writes',
    caller: 'from',
    server: 'on',
    targets: { id: 'message', run: 'run' },
    rule: replyAccess
  },
  replay: (_params, { runtime, replayedMutationReceipt }) => {
    const nudge = readMutationReplayNudge(replayedMutationReceipt)
    if (!nudge) {
      return undefined
    }
    replayMutationNudge(runtime, nudge)
    return { receipt: stripMutationReplayNudge(replayedMutationReceipt) }
  },
  handler: async (
    params,
    { orchestrationCaller, runtime, recordMutationReceipt, orchestrationMutation, signal },
    access
  ) => {
    const db = runtime.parts.orchestration.getOrchestrationDb()
    const { original } = access
    const action = params.action ?? 'answer'
    const body = params.body ?? ''
    const joining = joinsWorkersItMails(runtime, sessionCallerOf(orchestrationCaller)?.sessionId)
    const joinWorker = joining && (await joining)
    const joinReader = (question: QuestionRow, to: string) => {
      const asked = `dispatch:${question.dispatch_id}`
      if (to === asked) {
        joinWorker?.({ to, answers: true })
      }
      // Sent anywhere else, or awaited, the answer is read in the asker's own chat or terminal.
      const ask = questionAnswerWaitHandle(question)
      if (to !== asked || runtime.parts.mail.hasMessageWaiterFor(ask, 'status')) {
        const dispatch = db.dispatches.getDispatchContextById(question.dispatch_id)
        joinWorker?.({ to: dispatch?.assignee_handle ?? question.asker_handle, answers: true })
      }
    }
    const answerWithHold = <T extends { message: { to_handle: string } }>(
      receipt: T,
      question: { message_id: string; dispatch_id: string; run_id: string },
      duplicate: boolean,
      continuesWorker = false
    ) =>
      deliverQuestionReplyWithHold({
        runtime,
        db,
        recordMutationReceipt,
        receipt,
        question,
        duplicate,
        continuesWorker
      })
    if (access.kind === 'helper') {
      assertNonDelegatedReplyAction(action)
      const { question, answerer } = access
      const answered = db.questions.answerQuestion({
        onAccepted: joinReader,
        messageId: question.message_id,
        runId: question.run_id,
        answeredBy: answerer,
        captureSender: acceptedAnswerSender(
          runtime,
          `dispatch:${answerer.dispatchId}`,
          orchestrationCallerIdentity(runtime, {
            handle: params.from ?? '',
            session: orchestrationCaller,
            paneKey: orchestrationCaller
              ? undefined
              : runtime.parts.records.getTerminalPaneKey(params.from ?? '')
          })
        ),
        body
      })
      const receipt = {
        message: exposeMessage(answered.message),
        question: answered.question,
        duplicate: answered.duplicate
      }
      return answerWithHold(receipt, question, answered.duplicate, answered.continuesWorker)
    }
    if (access.kind === 'addressee') {
      assertNonDelegatedReplyAction(action)
      const { question, addressee } = access
      const answered = db.questions.answerQuestion({
        onAccepted: joinReader,
        messageId: question.message_id,
        runId: question.run_id,
        addressee,
        asker: finishedAskerMailbox(runtime, db, question.message_id),
        body
      })
      const receipt = {
        message: exposeMessage(answered.message),
        question: answered.question,
        duplicate: answered.duplicate
      }
      return answerWithHold(receipt, question, answered.duplicate)
    }
    if (access.kind === 'run') {
      assertNonDelegatedReplyAction(action)
      const { question, run } = access
      const answered = db.questions.answerQuestion({
        onAccepted: joinReader,
        messageId: question.message_id,
        runId: run.id,
        consumerGeneration: run.consumer_generation,
        captureSender: acceptedAnswerSender(
          runtime,
          `run:${run.id}`,
          orchestrationCallerIdentity(runtime, {
            handle: params.from ?? '',
            session: orchestrationCaller,
            paneKey: orchestrationCaller
              ? undefined
              : runtime.parts.records.getTerminalPaneKey(params.from ?? '')
          })
        ),
        body
      })
      const message = exposeMessage(answered.message)
      if (
        message.id !== answered.question.answer_message_id &&
        db.federatedDispatches.getFederatedDispatch(question.dispatch_id)
      ) {
        // The stored stamp only stops local delivery; the worker's host has not confirmed this reply.
        message.delivered_at = null
      }
      const receipt = withAnswerNext({
        message,
        question: answered.question,
        duplicate: answered.duplicate
      })
      return answerWithHold(receipt, question, answered.duplicate, answered.continuesWorker)
    }

    const peerRoute = db.peerMail.getPeerMailMessage(original.id)
    if (peerRoute) {
      assertNonDelegatedReplyAction(action)
      return await replyOverPeerMail({
        runtime,
        original,
        route: peerRoute,
        params: { ...params, body },
        orchestrationCaller,
        orchestrationMutation,
        recordMutationReceipt
      })
    }
    if (params.on !== undefined) {
      throw new OrchestrationError(
        'invalid_argument',
        `${params.id} did not come from another server, so its reply stays on this Orca. Drop --on. No reply was sent.`,
        { effectsApplied: false }
      )
    }
    if (db.runs.getRun(original.run_id)?.home_database === 'remote') {
      assertNonDelegatedReplyAction(action)
      return await replyToRemoteRunHome({
        runtime,
        db,
        original,
        params: { ...params, body },
        signal
      })
    }
    const delegated = await maybeHandleDelegatedQuestionReply({
      runtime,
      db,
      original,
      params,
      orchestrationCaller,
      recordMutationReceipt
    })
    if (delegated !== null) {
      return delegated
    }
    assertNonDelegatedReplyAction(action)
    // Await first, so the refusals and routing below read state as it is after the wait.
    const terminalRecipient = await resolveTerminalAgentRecipient(original.from_handle)
    // A finished task's worker never reads a reply to its report; refuse before marking or storing anything.
    const refuseFinished: RefuseFinished = (dispatchId, format) => {
      const followUp = dispatchId ? reportFollowUpAction(db, dispatchId) : undefined
      if (dispatchId && followUp) {
        throw new OrchestrationError('dispatch_inactive', format(dispatchId, followUp), {
          effectsApplied: false,
          followUp
        })
      }
    }
    refuseFinished(completionReportDispatchId(db, original), formatFinishedReportReplyRefusal)
    const recipient = refuseFinishedSenderOnUnreachable(db, original, refuseFinished, () =>
      resolveCheckedReplyRecipient(runtime, db, original, {
        from: params.from,
        caller: sessionCallerOf(orchestrationCaller),
        terminalRecipient
      })
    )
    const replyFrom = params.from ?? original.to_handle
    const answerTurn = await groupAnswerTurn(
      runtime,
      original,
      sessionCallerOf(orchestrationCaller)?.sessionId,
      body
    )
    const inGroup = botRequestRecord(db, original.thread_id ?? original.id)?.group !== undefined
    const bindGroupMail = answerTurn
      ? (messageId: string) =>
          runtimeBotGroups(runtime).store.bindPeerMail(messageId, answerTurn.operationId)
      : await prepareGroupMailBinding(runtime, inGroup ? orchestrationCaller : undefined)
    const senderDispatchId = db.dispatchLookup.getActiveDispatchForIdentity(
      replyFrom,
      runtime.parts.records.getTerminalPaneKey(replyFrom) ?? undefined
    )?.id
    // Read before the reply is stored, so a reply to one's own mail never counts as newer mail.
    const supersededWarning = supersededReplyWarning(db, original)
    // The answer's record and its mail commit together, so a crash between them can't keep one alone.
    const reply = runLifecycleWriteTransaction(db.db, 'reply_with_answer', () => {
      refuseLegacyAttachedRecipient(runtime, db, recipient.to, 'No reply was sent.')
      assertReplyDeliverable(runtime, db, recipient.to)
      refuseNewlyLegacyAttachedSender(runtime, db, original, terminalRecipient)
      // Refuses a group room's second answer, before the original is marked read.
      const answerPayload = botAnswerPayload(db, original, answerTurn !== null, recipient)
      const stored = db.messages.insertMessage({
        from: replyFrom,
        senderDispatchId,
        to: recipient.to,
        redirectedDispatchId: recipient.redirectedDispatchId,
        subject: replySubject(original.subject),
        body,
        threadId: original.thread_id ?? original.id,
        replyTo: original.id,
        runId: recipient.runId,
        payload: answerPayload,
        aboutRequest: answerPayload && original.id,
        ...(answerPayload ? { orcaAuthored: 'bot-answer' as const } : {})
      })
      bindGroupMail(stored.id)
      joinWorker?.(recipient)
      db.inbox.markAsRead([original.id], { kind: 'reply' })
      return stored
    })
    // Written only now, so a reply refused above (the room's second answer) never shows in it.
    if (answerTurn) {
      runtimeBotGroups(runtime).saveAnswer(answerTurn, body)
    }

    const warnings = [recipient.warning, supersededWarning].filter(
      (warning) => warning !== undefined
    )
    const receipt = {
      message: exposeMessage(reply),
      ...(warnings.length > 0 ? { warnings } : {})
    }
    const takenByWaiter = runtime.parts.mail.hasMessageWaiterFor(reply.to_handle, reply.type)
    const recorded = recordReceiptBeforeNudge(recordMutationReceipt, receipt, () =>
      runtime.parts.mail.notifyMessageArrived(reply.to_handle, reply.type)
    )
    return withDeliveryHoldWarning(recorded, runtime, db, reply.to_handle, takenByWaiter)
  }
})

/** Throws when a non-delegated reply uses delegated-only `--forward` or `--escalate`. */
function assertNonDelegatedReplyAction(action: 'answer' | 'forward' | 'escalate'): void {
  if (action !== 'answer') {
    throw new OrchestrationError(
      'invalid_argument',
      '--forward and --escalate can only be used when replying to a routed delegated task question.',
      { effectsApplied: false }
    )
  }
}

function deliverQuestionReplyWithHold<T extends { message: { to_handle: string } }>(input: {
  runtime: OrcaRuntimeService
  db: OrchestrationDb
  recordMutationReceipt: ((receipt: unknown) => void) | undefined
  receipt: T
  question: { message_id: string; dispatch_id: string; run_id: string }
  duplicate: boolean
  continuesWorker: boolean
}) {
  const { runtime, db, recordMutationReceipt, receipt, question, duplicate, continuesWorker } =
    input
  if (db.federatedDispatches.getFederatedDispatch(question.dispatch_id)) {
    return recordReceiptBeforeNudge(
      recordMutationReceipt,
      receipt,
      () => runtime.parts.orchestration.ensureOrchestrationFederationRelay(question.run_id),
      { kind: 'federation', runId: question.run_id }
    )
  }
  const target = receipt.message.to_handle
  const recorded = recordReceiptForPostCommitNudge(recordMutationReceipt, receipt, () => {
    const taken = deliverQuestionAnswer(runtime, question, target)
    if (continuesWorker) {
      const resume = () => continueUnreadWorkerMail(runtime, db, question.dispatch_id)
      // A woken ask reads the answer first; only one cancelled meanwhile leaves it unread.
      if (taken === 'ask') {
        setImmediate(resume)
      } else {
        resume()
      }
    }
    return taken
  })
  const taken = recorded.nudge()
  return withDeliveryHoldWarning(recorded.receipt, runtime, db, target, !!taken || duplicate)
}

async function maybeHandleDelegatedQuestionReply(input: {
  runtime: OrcaRuntimeService
  db: OrchestrationDb
  original: MessageRow
  params: { action?: 'answer' | 'forward' | 'escalate'; body?: string; from?: string }
  orchestrationCaller: Parameters<typeof sessionCallerOf>[0]
  recordMutationReceipt: ((receipt: unknown) => void) | undefined
}) {
  const dqId = delegatedQuestionIdForMessage(input.db, input.original.id)
  if (dqId === null) {
    return null
  }
  return handleDelegatedQuestionReply({
    runtime: input.runtime,
    db: input.db,
    original: input.original,
    dqId,
    action: input.params.action ?? 'answer',
    body: input.params.body,
    callerSessionId: sessionCallerOf(input.orchestrationCaller)?.sessionId,
    recordMutationReceipt: input.recordMutationReceipt
  })
}

/** The finished worker's own chat, as its new work came: nothing reads its old Dispatch any more. */
function finishedAskerMailbox(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  questionId: string
): { to: string; runId: string | undefined } | undefined {
  const question = db.questions.getQuestion(questionId)
  if (
    question?.status !== 'pending' ||
    runtime.parts.mail.hasMessageWaiterFor(questionAnswerWaitHandle(question), 'status')
  ) {
    return undefined
  }
  const asker = db.dispatches.getDispatchContextById(question.dispatch_id)?.assignee_handle
  return resolveReplyRecipient({
    runtime,
    db,
    originalFrom: orcaSessionIdOrHandle(asker ?? question.asker_handle, db),
    originalRunId: undefined,
    // Only a chat's question is addressed to another chat.
    terminalRecipient: null
  })
}

/** Throws `dispatch_inactive` when that Dispatch's worker has finished. */
type RefuseFinished = (
  dispatchId: string | undefined,
  format: typeof formatFinishedReportReplyRefusal
) => void

// Mail an ended worker sent before closing (question, escalation) names a gone terminal: say the worker ended.
function refuseFinishedSenderOnUnreachable<T>(
  db: OrchestrationDb,
  original: MessageRow,
  refuseFinished: RefuseFinished,
  resolve: () => T
): T {
  try {
    return resolve()
  } catch (error) {
    if (!(error instanceof OrchestrationError) || error.code !== 'terminal_not_found') {
      throw error
    }
    refuseFinished(
      readMessageSenderDispatch(db, original.id)?.dispatchId,
      formatFinishedSenderReplyRefusal
    )
    throw error
  }
}

// The answer turn awaited: a bare sender may have taken another Orca's Task meanwhile, wherever it routed.
function refuseNewlyLegacyAttachedSender(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  original: MessageRow,
  terminalRecipient: TerminalAgentRecipient
): void {
  const from = original.from_handle
  // Cheap first for a terminal handle; a session address names its terminal only through the resolver.
  const session = from.startsWith(ORCA_SESSION_ADDRESS_PREFIX) || isOrcaSessionId(from)
  if (
    !session &&
    !legacyAttachmentRefusal(db, from, runtime.parts.records.getLiveTerminalPaneKey(from))
  ) {
    return
  }
  const current = resolveBareOrchestrationRecipient({
    runtime,
    db,
    handle: from,
    senderRunId: original.run_id,
    terminalRecipient
  })
  if (!current.ok && isLegacyAttachmentRefusal(current)) {
    throw legacyAttachmentError(current, 'No reply was sent.')
  }
}
