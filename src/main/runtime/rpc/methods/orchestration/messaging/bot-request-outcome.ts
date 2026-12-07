/** How a bot request ends, back to the bot that sent it: the answer's reply carries what to do with it,
 * a post where the asker asked is noted so the answer is never passed on twice, and a request that
 * ends with no answer, or is dropped unread, wakes the sender to tell the asker. */

import type { MessageRow } from '../../../../orchestration/db/orchestration-records'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import { botOfSession } from '../../../../../bots/bot-session-tabs'
import { botRequestRecord } from './bot-request-record'
import { ensureSenderRecords, tellSender, tellSenderNotStarted } from './bot-request-sender-notice'
import { noteBotQuestionFailure } from './bot-question-notices'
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
import { chatHandles, sessionMailboxes } from './bot-status-waiting-ask'
import { hasDeliverableFollowUpMail } from '../../../../orchestration/mailbox/questions/question-reconcile'
import { ORCA_SESSION_ADDRESS_PREFIX } from '../../../../../../shared/agent-session/identity/orca-session-address-prefix'
import { exposeUtcTimestamp } from '../../../../orchestration/db/utc-timestamp'

export {
  botAnswerOf,
  botAnswerPayload,
  groupAnswerTurn,
  isBotAnswerTo,
  noteBotRequestPost
} from './bot-request-answer'

const ACTIVE_DISPATCH = new Set(['pending', 'dispatched'])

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
  const bot = botOfSession(runtime.bots, sessionId)
  if (!bot) {
    return
  }
  const db = runtime.getOrchestrationDb()
  const wokenParentIds = new Set<string>()
  const requestIds = await botRequestsTurnAnswered(
    await (await requireStructuredHost(runtime)).journalReads(sessionId),
    turnId,
    (messageId) => db.getBotRequest(messageId) !== undefined,
    {
      reportFallback: !refusedSend,
      parentRequestOf: (messageId) => {
        // Select only reply_to and thread_id by PK — avoids hydrating message bodies.
        const row = db.db
          .prepare('SELECT reply_to, thread_id FROM messages WHERE id = ?')
          .get(messageId)
        const childId =
          typeof row?.reply_to === 'string'
            ? row.reply_to
            : typeof row?.thread_id === 'string'
              ? row.thread_id
              : null
        const child = childId ? botRequestRecord(db, childId) : null
        const parentId = child?.fromBotId === bot.id ? (child.answersRequest ?? null) : null
        if (parentId) {
          wokenParentIds.add(parentId)
        }
        return parentId
      }
    }
  )
  // Questions are decided by the question reconciler (mailbox/questions), from who took them.
  const open = requestIds.flatMap((id) => {
    const request = db.getBotRequest(id)
    return request?.purpose === 'handoff' && db.getBotRequestOutcome(id) === null
      ? [{ id, request }]
      : []
  })
  if (open.length === 0) {
    return
  }
  // Its workers' reports wake it again, still on these requests.
  const working = db
    .listDispatchIdsCreatedBySession(sessionId, 50)
    .some((id) => ACTIVE_DISPATCH.has(db.getDispatchContextById(id)?.status ?? ''))
  if (working) {
    return
  }
  const handles = why === 'ended' ? chatHandles(sessionId) : []
  const toSettle =
    why === 'ended'
      ? open.filter(({ id }) => {
          const record = botRequestRecord(db, id)
          // A chain child stays open on soft end so its sender keeps waiting instead of redoing it.
          if (record?.answersRequest !== undefined && !record.group) {
            return false
          }
          // A parent yields while a linked child request is still open; child settlement wakes it.
          return !db.hasOpenChildBotRequest({
            fromBotId: bot.id,
            fromHandles: handles,
            parentId: id
          })
        })
      : open
  if (toSettle.length === 0) {
    return
  }
  const messages = toSettle.map(({ id }) => db.getMessageById(id))
  await ensureSenderRecords(runtime, messages)
  // Follow-up mail defers acting-turn parents only; a parent recovered via a child's wake has no
  // child link on a later unrelated turn, so settle it now instead of deferring again.
  const deferActing =
    why === 'ended' && hasDeliverableFollowUpMail(db, sessionMailboxes(db, handles), requestIds)
  for (const message of messages) {
    if (message && (!deferActing || wokenParentIds.has(message.id))) {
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

/** Runs this chat coordinated, mapped to the handoff cutoff timestamp when another live chat now
 *  coordinates the Run (null when retired or still owned by `onlyTo`). */
function runDropCutoffs(db: OrchestrationDb, onlyTo: string): Map<string, string | null> {
  const cutoffs = new Map<string, string | null>()
  const rows = db.db
    .prepare(
      `SELECT h.run_id AS run_id, r.coordinator_orca_session_id AS current_session,
              hc.first_bound_at AS current_bound_at
         FROM run_coordinator_handles h
         JOIN runs r ON r.id = h.run_id
         LEFT JOIN run_coordinator_handles hc
           ON hc.run_id = r.id
          AND hc.terminal_handle = 'orca_session_id:' || r.coordinator_orca_session_id
        WHERE h.terminal_handle = ?`
    )
    .all(`${ORCA_SESSION_ADDRESS_PREFIX}${onlyTo}`)
  for (const row of rows) {
    if (typeof row.run_id !== 'string') {
      continue
    }
    const current = typeof row.current_session === 'string' ? row.current_session : null
    const boundAt =
      typeof row.current_bound_at === 'string' ? exposeUtcTimestamp(row.current_bound_at) : null
    // Drop unconditionally if retired/still owned by onlyTo; if handed over to another live chat,
    // drop only read handoffs created before that chat took over the Run.
    cutoffs.set(`run:${row.run_id}`, current && current !== onlyTo ? (boundAt ?? '') : null)
  }
  return cutoffs
}

/** Requests a bot will never answer: it was paused or deleted, or its Chat replaced or deleted. */
export async function dropUnreadBotRequests(
  runtime: OrcaRuntimeService,
  botId: string,
  why: 'paused' | 'deleted' | 'new-chat' | 'chat-deleted',
  /** Only those mailed to this conversation (the Chat a new one replaced, or a deleted chat). */
  onlyTo?: string
): Promise<void> {
  try {
    const db = runtime.getOrchestrationDb()
    const matchesTarget = (message: MessageRow) => !onlyTo || message.to_handle.endsWith(onlyTo)
    const unread = db.listUnreadBotRequests(botId).filter(({ message }) => matchesTarget(message))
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
    const droppedById = new Map<string, MessageRow>()
    for (const { request, message } of unread) {
      if (request.purpose !== 'question') {
        droppedById.set(message.id, message)
      }
    }
    // Pausing only holds new unread mail and does not abort running turns or workers, so only
    // terminal chat/bot drops settle read-but-unanswered handoffs.
    if (why !== 'paused') {
      const cutoffs = onlyTo ? runDropCutoffs(db, onlyTo) : null
      for (const { message } of db.listOpenBotHandoffs(botId)) {
        const cutoff = cutoffs?.get(message.to_handle)
        const ownedRunRead =
          Boolean(message.read) &&
          cutoff !== undefined &&
          (cutoff === null || message.created_at <= cutoff)
        if (matchesTarget(message) || ownedRunRead) {
          droppedById.set(message.id, message)
        }
      }
    }
    const dropped = [...droppedById.values()]
    await ensureSenderRecords(runtime, dropped)
    for (const message of dropped) {
      const wasRead = Boolean(message.read)
      // Read in the same write as its outcome and notice, so the drop is never half done.
      tellSender(
        runtime,
        db,
        message,
        'dropped',
        why,
        undefined,
        wasRead ? () => {} : () => db.markAsRead([message.id], { kind: 'dropped', why }),
        wasRead
      )
    }
  } catch (error) {
    // The change itself stands; only the senders go untold.
    console.warn('[bots] could not tell senders of dropped bot requests', error)
  }
  // A paused or deleted bot's chat no longer takes mail: a question it read waits on nothing now.
  runtime.questionReconciler?.decideAll()
}
