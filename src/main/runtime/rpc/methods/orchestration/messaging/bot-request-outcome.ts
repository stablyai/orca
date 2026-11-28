/** How a bot request ends, back to the bot that sent it: the answer's reply carries what to do with it,
 * a post where the asker asked is noted so the answer is never passed on twice, and a request that
 * ends with no answer, or is dropped unread, wakes the sender to tell the asker. */

import type { MessageRow } from '../../../../orchestration/db/orchestration-records'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import {
  botAnswerView,
  botRequestAnswerRef,
  botRequestSenderName
} from '../../../../../bots/bot-request-view'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'
import { botOfSession } from '../../../../../bots/bot-session-tabs'
import { runtimeBotGroups } from '../../../../../bots/bot-group-runtime'
import { awaitsAnswer } from '../../../../../bots/bot-request-policy'
import { readBotTurn } from './bot-recipient'
import { botRequestRecord } from './bot-request-record'
import { ensureSenderRecords, tellSender, tellSenderNotStarted } from './bot-request-sender-notice'
import { noteBotQuestionFailure } from './bot-question-notices'
import { passedOnRequestIds } from '../../../../orchestration/mailbox/questions/question-reconcile'
import { runLifecycleWriteTransaction } from '../../../../orchestration/db/lifecycle-write-transaction-runner'
import {
  stampQuestionTakes,
  type MailTaker
} from '../../../../orchestration/db/messages/mail-taker'
import { getStructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { TurnEndedVerdict } from '../../../../../native-chat/agent-session-wire/structured-agent-session-turn-context'
import type { StructuredAgentSessionRequestFailure } from '../../../../../native-chat/agent-session-wire/observations/structured-agent-session-request-failures'
import { requireStructuredHost } from '../../../../../bots/bot-chat-session'
import { botRequestsTurnAnswered } from '../../../../../bots/bot-turn-answered-requests'
import { readChatRequestFailure } from '../../../../orchestration/workers/turn-stops/chat-request-error-read'
import { agentSubmissionNeverHandedOver } from '../../../../../../shared/agent-session/requests/agent-did-not-start'
import type { AgentJournalSubmission } from '../../../../../../shared/agent-session/journal/agent-session-journal-types'
import { redactFailure } from '../../../../orchestration/workers/turn-stops/worker-turn-stop-wording'
import { failureNamingHostCap } from './turn-host-cap-refusal'
import { createChatOrcaSessionIdResolver } from '../../../../orchestration/addressing/session-lineage/canonical-orca-session-id'
import { readAgentSessionRecordStore } from '../../../../orchestration/addressing/session-lineage/structured-session-lineage'
import { parseOrcaSessionAddress } from '../../../../../../shared/agent-session/identity/orca-session-address'

const ACTIVE_DISPATCH = new Set(['pending', 'dispatched'])

/** The payload a reply to a request carries: what the sender does with the answer. */
export function botAnswerPayload(
  db: OrchestrationDb,
  original: MessageRow,
  shownInRoom = false
): string | undefined {
  const answer = botAnswerOf(db, original, shownInRoom).botAnswer
  return answer
    ? JSON.stringify({ requestId: answer.requestId, botAnswer: answer.view })
    : undefined
}

/** The answer a reply to a request is, recorded once; empty for a reply to other mail. */
export function botAnswerOf(
  db: OrchestrationDb,
  original: MessageRow,
  shownInRoom = false
): { botAnswer?: { requestId: string; view: Record<string, string> } } {
  const record = botRequestRecord(db, original.id)
  if (!record) {
    return {}
  }
  // A reply would wake the sender, who expects nothing back, and could start two bots replying in turn.
  if (!awaitsAnswer(record.purpose)) {
    throw new OrchestrationError(
      'invalid_argument',
      `That was status from ${botRequestSenderName(record, original.from_handle)}, for your information, so there is nothing to answer and nothing was sent.`
    )
  }
  const answer = db.recordBotAnswer(original.id)
  // A group room's request is answered once, as its room shows it.
  if (!answer && record.group) {
    throw new OrchestrationError(
      'already_answered',
      "You already answered that request, so send new mail if there's more to say."
    )
  }
  // Settle any open same-agent pass-on mail so the other chat's turn end never sends a false fallback.
  if (record.purpose === 'question') {
    for (const passedId of passedOnRequestIds(db, original.id)) {
      db.recordBotAnswer(passedId)
    }
  }
  // A later reply (the result after an acceptance) is an answer too: the asker reads it the same way,
  // and the card shows the newest. Only the first records the outcome.
  return {
    botAnswer: {
      requestId: original.id,
      view: botAnswerView(record, answer?.posted ?? false, shownInRoom)
    }
  }
}

/** The room turn a group member's answer to a request shows on, read before the reply is written;
 *  null outside a group room, or where the room cannot show it. Never fails the reply. */
export async function groupAnswerTurn(
  runtime: OrcaRuntimeService,
  original: MessageRow,
  callerSessionId: string | undefined,
  body: string
): Promise<string | null> {
  const record = botRequestRecord(runtime.getOrchestrationDb(), original.id)
  const group = record?.group
  if (!group || callerSessionId !== group.targetSessionId || !awaitsAnswer(record.purpose)) {
    return null
  }
  return runtimeBotGroups(runtime)
    .answerTurn(callerSessionId, body)
    .catch((error: unknown) => {
      console.warn('[bot-groups] could not find the room turn for an answer', error)
      return null
    })
}

/** True when a reply's payload is the answer to this request. */
export function isBotAnswerTo(payload: string | null | undefined, requestId: string): boolean {
  if (!payload) {
    return false
  }
  try {
    const parsed: unknown = JSON.parse(payload)
    return (
      typeof parsed === 'object' &&
      parsed !== null &&
      'botAnswer' in parsed &&
      'requestId' in parsed &&
      parsed.requestId === requestId
    )
  } catch {
    return false
  }
}

/** After a post: when it went where the request it answers was asked, the request is answered there. */
export async function noteBotRequestPost(
  runtime: OrcaRuntimeService,
  sessionId: string,
  ref: string | undefined
): Promise<void> {
  const db = runtime.getOrchestrationDb()
  const { turn } = await readBotTurn(runtime, db, sessionId)
  for (const requestId of turn.requestIds) {
    const record = botRequestRecord(db, requestId)
    const answerRef = record ? botRequestAnswerRef(record) : null
    // A message ref in the thread starts with the thread's ref.
    if (answerRef && ref && `${ref}:`.startsWith(`${answerRef}:`)) {
      db.recordBotRequestOutcome(requestId, 'posted')
    }
  }
}

/** A turn on a request ended: with no answer and no work still running for it, the sender is told.
 *  A failed turn is told by `settleBotRequestFailure`, which knows why. */
export async function settleBotRequestTurn(
  runtime: OrcaRuntimeService,
  sessionId: string,
  turnId: string,
  ended?: TurnEndedVerdict
): Promise<void> {
  if (ended?.outcome !== 'failure') {
    await settleBotRequests(runtime, sessionId, turnId, { why: 'ended' })
  }
}

/** A bot's request failed: the sender hears why, in the words its chat and worker escalations show. */
export async function settleBotRequestFailure(
  runtime: OrcaRuntimeService,
  failure: StructuredAgentSessionRequestFailure
): Promise<void> {
  if (!botOfSession(runtime.bots, failure.sessionId)) {
    return
  }
  const { error, submission } = await readChatRequestFailure(failure)
  // A refused send whose rows can't be read (its chat was replaced or is gone) proves nothing about
  // its requests: never tell their senders to take them over on that.
  if (failure.kind === 'refused-send' && (error === null || !submission)) {
    return
  }
  if (
    failure.kind === 'turn' &&
    error?.kind === 'usageLimitReached' &&
    (await getStructuredAgentSessionHost()?.usageLimitContinue?.awaitLimitSwitch?.(
      failure.sessionId,
      failure.id
    )) === 'moved'
  ) {
    return
  }
  const why = (await continuesAfterUsageLimit(failure.sessionId)) ? 'failed-continues' : 'failed'
  const text = await failureNamingHostCap(runtime.getOrchestrationDb(), failure, error)
  // The reason is mailed to other agents and paired computers, so redact it as worker escalations do.
  const reason = text ? redactFailure(text) : undefined
  noteBotQuestionFailure(failure.sessionId, { requestId: failure.id, why, reason })
  // A send never handed to the agent never reached it: the request is still open, and Orca hands it
  // over again on the chat's next turn that starts (or its Retry card does), so its sender hears
  // that, and is never told to take it over. The mail lane keeps a rejected send held and resends
  // it once a later send in that chat is accepted (settleStructuredMailAttempt's 'rejected' case).
  if (failure.kind === 'refused-send' && submission && agentSubmissionNeverHandedOver(submission)) {
    await tellPendingNotStarted(runtime, failure, submission, reason)
    return
  }
  // A refused send settles only itself: other agents' mail refused says nothing of earlier requests.
  await settleBotRequests(runtime, failure.sessionId, failure.id, {
    why,
    reason,
    refusedSend: failure.kind === 'refused-send'
  })
}

/** The open requests a send never handed to its agent carried each get their one notice. A sender
 *  Orca can't verify yet is not told now; the request stays open, so it still ends as it would. */
async function tellPendingNotStarted(
  runtime: OrcaRuntimeService,
  failure: StructuredAgentSessionRequestFailure,
  submission: AgentJournalSubmission,
  reason: string | undefined
): Promise<void> {
  const db = runtime.getOrchestrationDb()
  const { sessionId } = failure
  const { journal } = await (await requireStructuredHost(runtime)).conversation(sessionId)
  const requestIds = await botRequestsTurnAnswered(
    journal.reads,
    failure.id,
    (messageId) => db.getBotRequest(messageId) !== undefined,
    { reportFallback: false }
  )
  if (requestIds.length === 0) {
    return
  }
  const messages = requestIds.map((id) => db.getMessageById(id))
  await ensureSenderRecords(runtime, messages)
  await journal.readInOrder(async (reads) => {
    // The mailbox reserves the card id across retries. Hold journal writes through the notice.
    const cardId = submission.queuedMessageId ?? submission.keptAsQueuedMessageId
    if (cardId !== undefined) {
      const queue = await reads.queue({
        kind: 'get',
        messageId: cardId,
        facts: { reopenFloor: null }
      })
      const consumedAs =
        submission.queuedMessageId === undefined ? null : submission.clientMessageId
      if (
        queue.kind !== 'get' ||
        queue.card?.state !== 'returned' ||
        queue.card.consumedAs !== consumedAs
      ) {
        return
      }
    }
    const attempt = { sessionId, operationId: cardId ?? submission.clientMessageId }
    for (const message of messages) {
      if (message) {
        tellSenderNotStarted(runtime, db, message, attempt, { card: cardId !== undefined, reason })
      }
    }
  })
}

async function settleBotRequests(
  runtime: OrcaRuntimeService,
  sessionId: string,
  turnId: string,
  {
    why,
    reason,
    refusedSend = false
  }: { why: 'ended' | 'failed' | 'failed-continues'; reason?: string; refusedSend?: boolean }
): Promise<void> {
  // Every chat's turn ends here; only a bot's can be on a request.
  if (!botOfSession(runtime.bots, sessionId)) {
    return
  }
  const db = runtime.getOrchestrationDb()
  const requestIds = await botRequestsTurnAnswered(
    await (await requireStructuredHost(runtime)).journalReads(sessionId),
    turnId,
    (messageId) => db.getBotRequest(messageId) !== undefined,
    { reportFallback: !refusedSend }
  )
  // Questions are decided by the question reconciler (mailbox/questions), from who took them.
  const open = requestIds.filter(
    (id) => db.getBotRequest(id)?.purpose === 'handoff' && db.getBotRequestOutcome(id) === null
  )
  if (open.length === 0) {
    return
  }
  // Its workers' reports wake it again, still on these requests.
  const working = db
    .listDispatchIdsCreatedBySession(sessionId, 50)
    .some((id) => ACTIVE_DISPATCH.has(db.getDispatchContextById(id)?.status ?? ''))
  const messages = working ? [] : open.map((id) => db.getMessageById(id))
  await ensureSenderRecords(runtime, messages)
  for (const message of messages) {
    if (message) {
      tellSender(runtime, db, message, 'unanswered', why, reason)
    }
  }
}

/** Orca sends the chat "continue" once the limit resets, which runs the failed turn's work again.
 *  Nothing else reruns a failed turn on its own: Resume releases only the mail queued behind it. */
async function continuesAfterUsageLimit(sessionId: string): Promise<boolean> {
  const host = getStructuredAgentSessionHost()
  return (await host?.readUsageLimitContinue(sessionId))?.state === 'scheduled'
}

/** Requests a bot will never read: it was paused or deleted, or its Chat replaced. */
export async function dropUnreadBotRequests(
  runtime: OrcaRuntimeService,
  botId: string,
  why: 'paused' | 'deleted' | 'new-chat' | 'moved-home' | 'chat-deleted',
  /** Only those mailed to this conversation (the Chat a new one replaced, or a deleted chat). */
  onlyTo?: string
): Promise<void> {
  try {
    const db = runtime.getOrchestrationDb()
    // Mail is addressed to the conversation's /clear root; the stored id may be a successor.
    const rootOf = createChatOrcaSessionIdResolver(readAgentSessionRecordStore())
    const wanted = onlyTo ? rootOf(onlyTo) : null
    const suffix = onlyTo ?? ''
    const unread = db.listUnreadBotRequests(botId).filter(({ message }) => {
      if (!wanted) {
        return true
      }
      const addressed = parseOrcaSessionAddress(message.to_handle)
      return addressed ? rootOf(addressed) === wanted : message.to_handle.endsWith(suffix)
    })
    // A question is dropped as a take: the reconciler tells its asker, and retries an asker it
    // can't verify yet. One being handed to the chat now is taken unread; a handover that still
    // reaches the chat reads it, and a later answer still lands.
    for (const { request, message } of unread) {
      if (request.purpose === 'question') {
        runLifecycleWriteTransaction(db.db, 'drop_bot_question', () => {
          const dropped: MailTaker = { kind: 'dropped', why }
          if (db.getStructuredMailSendsForMessages([message.id]).length === 0) {
            db.markAsRead([message.id], dropped)
          } else {
            stampQuestionTakes(db, [message.id], dropped)
          }
        })
      }
    }
    const dropped = unread
      .filter(({ request }) => request.purpose !== 'question')
      .map(({ message }) => message)
    await ensureSenderRecords(runtime, dropped)
    for (const message of dropped) {
      // Read in the same write as its outcome and notice, so the drop is never half done.
      tellSender(runtime, db, message, 'dropped', why, undefined, () =>
        db.markAsRead([message.id], { kind: 'dropped', why })
      )
    }
  } catch (error) {
    // The change itself stands; only the senders go untold.
    console.warn('[bots] could not tell senders of dropped bot requests', error)
  }
  // A paused or deleted bot's chat no longer takes mail: a question it read waits on nothing now.
  runtime.questionReconciler?.decideAll()
}
