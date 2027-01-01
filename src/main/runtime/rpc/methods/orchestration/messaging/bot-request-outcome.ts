/** How a bot request ends, back to the bot that sent it: the answer's reply carries what to do with it,
 * a post where the asker asked is noted so the answer is never passed on twice, and a request that
 * ends with no answer, or is dropped unread, wakes the sender to tell the asker. */

import { structuredAgentSessionSendTurn } from '#shared/structured-agent-session-send-turn'
import { structuredAgentSessionTurnFailureLine } from '#shared/agent-session/requests/structured-agent-session-turn-failure'
import type { MessageRow } from '../../../../orchestration/db/orchestration-records'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import { botOfSession } from '../../../../../bots/chats/bot-session-tabs'
import { botRequestRecord } from './bot-request-record'
import { readBotTurnRequests } from './bot-turn-requests'
import {
  ensureSenderRecords,
  tellSender,
  tellSenderHeld,
  tellSenderNotStarted
} from './bot-request-sender-notice'
import { noteBotQuestionFailure } from './bot-question-notices'
import { runLifecycleWriteTransaction } from '../../../../orchestration/db/lifecycle-write-transaction-runner'
import {
  stampQuestionTakes,
  type MailTaker
} from '../../../../orchestration/db/messages/mail-taker'
import { formatUsageLimitResetClock } from '#shared/agent-session/failures/agent-session-usage-limit'
import { getStructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { TurnEndedVerdict } from '../../../../../native-chat/agent-session-wire/structured-agent-session-turn-context'
import type { StructuredAgentSessionRequestFailure } from '../../../../../native-chat/agent-session-wire/observations/structured-agent-session-request-failures'
import type { JournalSqlReads } from '../../../../../native-chat/agent-session-journal/journal-sql-reads'
import type { UsageLimitFallbackOutcome } from '../../../../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-fallback-move-of'
import { requireStructuredHost } from '../../../../../bots/hosts/bot-structured-host'
import { runFallbackMove } from '../../../../../bots/bot-run-fallback-follow'
import { botRequestsTurnAnswered } from '../../../../../bots/requests/bot-turn-answered-requests'
import { readChatRequestFailure } from '../../../../orchestration/workers/turn-stops/chat-request-error-read'
import { agentSubmissionNeverHandedOver } from '../../../../../../shared/agent-session/requests/agent-did-not-start'
import type { AgentJournalSubmission } from '../../../../../../shared/agent-session/journal/agent-session-journal-types'
import {
  chatRequestError,
  withGatewayRefusalDetail
} from '../../../../orchestration/workers/turn-stops/chat-worker-error-words'
import { agentJournalSubmissionKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import { PROVIDER_EXIT_ROW_PREFIX } from '#shared/agent-session/lifecycle/stopping/agent-session-stop-row-identity'
import { redactFailure } from '../../../../orchestration/workers/turn-stops/worker-turn-stop-wording'
import { alertBotSideChatFailure } from '../../../../../bots/runs/bot-side-chat-failure-alert'
import { failureNamingHostCap } from './turn-host-cap-refusal'
import { chatHandles, sessionMailboxes } from './bot-status-waiting-ask'
import { hasDeliverableFollowUpMail } from '../../../../orchestration/mailbox/questions/question-reconcile'
import { ORCA_SESSION_ADDRESS_PREFIX } from '../../../../../../shared/agent-session/identity/orca-session-address-prefix'
import {
  atLatestTurnEnd,
  botChatWorking,
  finishBotHandoffs,
  passedOnForEnded,
  type HandoffRecovery
} from './bot-handoff-end'

export {
  botAnswerOf,
  botAnswerPayload,
  groupAnswerTurn,
  isBotAnswerTo,
  noteBotRequestPost
} from './bot-request-answer'

/** A turn on a request ended: with no answer and no work still running for it, the sender is told.
 *  A failed turn is told by `settleBotRequestFailure`, which knows why. */
export async function settleBotRequestTurn(
  runtime: OrcaRuntimeService,
  sessionId: string,
  turnId: string,
  ended?: TurnEndedVerdict
): Promise<void> {
  if (ended?.outcome !== 'failure' && botOfSession(runtime.parts.bots.records, sessionId)) {
    const chat = new BotRequestChat(runtime, sessionId)
    await chat.settle(turnId, { why: 'ended', ended })
    await recheckBotHandoffs(runtime, chat.db, sessionId)
  }
}

/** A bot's request failed: the sender hears why, in the words its chat and worker escalations show. */
export async function settleBotRequestFailure(
  runtime: OrcaRuntimeService,
  failure: StructuredAgentSessionRequestFailure,
  /** The chat's move to a fallback agent, when this failure may start one. */
  move?: Promise<UsageLimitFallbackOutcome>
): Promise<void> {
  const bot = botOfSession(runtime.parts.bots.records, failure.sessionId)
  if (!bot) {
    return
  }
  const moved = (await move) ?? 'none'
  const { error, submission } = await readChatRequestFailure(failure)
  // A refused send whose rows can't be read (its chat was replaced or is gone) proves nothing about
  // its requests: never tell their senders to take them over on that.
  if (failure.kind === 'refused-send' && (error === null || !submission)) {
    return
  }
  const limited = failure.kind === 'turn' && error?.kind === 'usageLimitReached'
  const chat = new BotRequestChat(runtime, failure.sessionId)
  const { host, db } = chat
  const notice = limited
    ? await host?.usageLimitContinue
        ?.noticeAt(failure.sessionId, failure.id)
        .catch(() => 'held' as const)
    : undefined
  if (notice === 'superseded') {
    return
  }
  const switching = notice === 'moved' || notice === 'held'
  if (switching) {
    await chat.settle(failure.id, {
      why: 'held',
      reason:
        notice === 'held'
          ? 'Orca could not move this chat to another account yet. It is still trying.'
          : undefined
    })
  }
  if (switching || submission?.continuesTurnItemId) {
    await recheckBotHandoffs(runtime, db, failure.sessionId)
  }
  if (switching) {
    return
  }
  const scheduled = limited ? undefined : await host?.readUsageLimitContinue(failure.sessionId)
  const continues =
    typeof notice === 'number' ||
    (scheduled?.turnItemId === failure.id && scheduled.state === 'scheduled')
  const why = continues ? 'failed-continues' : 'failed'
  const text =
    typeof notice === 'number'
      ? `Usage limit reached. Orca continues at ${formatUsageLimitResetClock(notice)}.`
      : await failureNamingHostCap(db, failure, error)
  // The reason is mailed to other agents and paired computers, so redact it as worker escalations do.
  const reason = text ? redactFailure(withGatewayRefusalDetail(text, error)) : undefined
  noteBotQuestionFailure(failure.sessionId, { requestId: failure.id, why, reason })
  // A send never handed to the agent never reached it: the request is still open, and Orca hands it
  // over again on the chat's next turn that starts (or its Retry card does), so its sender hears
  // that, and is never told to take it over. The mail lane keeps a rejected send held and resends
  // it once a later send in that chat is accepted (settleStructuredMailAttempt's 'rejected' case).
  if (failure.kind === 'refused-send' && submission && agentSubmissionNeverHandedOver(submission)) {
    await tellPendingNotStarted(runtime, failure, submission, reason)
    return
  }
  // The fallback agent goes on with the work, so a handoff stays open until that ends. A limited chat's
  // move comes later, from the sweep, also when its own continue is off.
  const due = limited && !continues && (await runFallbackMove(host, failure.sessionId, failure.id))
  const held = failure.kind === 'turn' && (moved !== 'none' || Boolean(due))
  // A refused send settles only itself: other agents' mail refused says nothing of earlier requests.
  const refusedSend = failure.kind === 'refused-send'
  await chat.settle(failure.id, held ? { why: 'held' } : { why, reason, refusedSend })
  if (!refusedSend) {
    await recheckBotHandoffs(runtime, db, failure.sessionId, held ? undefined : failure.id)
  }
  await alertBotSideChatFailure(runtime, bot, failure, { error, why, reason })
}

/** The open requests a send never handed to its agent carried each get their one notice. A sender
 *  Orca can't verify yet is not told now; the request stays open, so it still ends as it would. */
async function tellPendingNotStarted(
  runtime: OrcaRuntimeService,
  failure: StructuredAgentSessionRequestFailure,
  submission: AgentJournalSubmission,
  reason: string | undefined
): Promise<void> {
  const db = runtime.parts.orchestration.getOrchestrationDb()
  const { sessionId } = failure
  const { journal } = await (await requireStructuredHost(runtime)).conversation(sessionId)
  const requestIds = await botRequestsTurnAnswered(
    journal.reads,
    failure.id,
    (messageId) => (db.botRequests.getBotRequest(messageId) ? [messageId] : []),
    { reportFallback: false }
  )
  if (requestIds.length === 0) {
    return
  }
  const messages = requestIds.map((id) => db.inbox.getMessageById(id))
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

const PROVIDER_EXIT_ROW_KEY = agentJournalSubmissionKey(PROVIDER_EXIT_ROW_PREFIX)

class BotRequestChat {
  constructor(
    readonly runtime: OrcaRuntimeService,
    readonly sessionId: string,
    readonly db = runtime.parts.orchestration.getOrchestrationDb(),
    readonly host = getStructuredAgentSessionHost()
  ) {}

  private get current() {
    return !this.db.isClosed && this.host === getStructuredAgentSessionHost()
  }

  async settle(turnId: string, verdict: Parameters<typeof settleBotRequests>[2]) {
    if (this.current) {
      await settleBotRequests(this, turnId, verdict)
    }
  }

  private async openedBy(reads: JournalSqlReads, turn: string) {
    const { opener } = await reads.turnAttribution(turn, Number.MAX_SAFE_INTEGER)
    return opener ? await reads.acceptedSendOfRow(opener.itemId) : null
  }

  // A newer prompt can clear the chat’s stop. Only an automatic send continues this turn.
  async follow(heldTurn: string, failedTurn?: string) {
    const { host, sessionId } = this
    if (!host) {
      return
    }
    const reads = await host.journalReads(sessionId)
    // A later Continue can name an earlier turn, so mail the held turn took is settled separately.
    const settleFrom = async (last: string, verdict: Parameters<typeof this.settle>[1]) => {
      for (const id of new Set([last, heldTurn])) {
        await this.settle(id, verdict)
      }
    }
    let turn = heldTurn
    for (;;) {
      // Every Antigravity Continue names the first limited turn, so also look from the one this turn continued.
      const openedBy = await this.openedBy(reads, turn)
      const turns = openedBy?.continuesTurnItemId ? [turn, openedBy.continuesTurnItemId] : [turn]
      for (const id of turns) {
        const disposition = await host.usageLimitContinue.disposition(sessionId, id)
        if (disposition !== 'ended' || !this.current) {
          return
        }
      }
      const sent = await reads.turnContinuation(turns)
      if (
        !sent ||
        sent.clientMessageId === openedBy?.clientMessageId ||
        sent.dispatchState === 'rejected'
      ) {
        // Told again once the move to a fallback agent is made or given up.
        if (
          host.usageLimitContinue.fallback.isMovingUnresponsive(sessionId) ||
          (await runFallbackMove(host, sessionId, turn))?.kind === 'due'
        ) {
          return
        }
        break
      }
      const { clientMessageId, payloadFingerprint: fingerprint } = sent
      const snapshot = await reads.automationRun(clientMessageId, [clientMessageId])
      const answer = structuredAgentSessionSendTurn(snapshot, { clientMessageId, fingerprint })
      const next = answer.kind === 'turn' ? answer : answer.kind === 'shared' ? answer.turn : null
      if (!next) {
        return
      }
      if (next.turn.state !== 'completed' && next.itemId !== failedTurn) {
        if (next.turn.state !== 'interrupted' || next.turn.outcome) {
          return
        }
        // Interrupted can also mean that Orca quit. After a restart only the saved exit row proves a crash.
        const { items } = await reads.requestFailure('turn', next.itemId)
        if (!items.some((item) => item.itemId.startsWith(PROVIDER_EXIT_ROW_KEY))) {
          return
        }
      }
      if (next.turn.outcome === 'success') {
        await settleFrom(next.itemId, { why: 'ended' })
        return
      }
      turn = next.itemId
    }
    const snapshot = await reads.requestFailure('turn', turn)
    const line = structuredAgentSessionTurnFailureLine(snapshot.items, turn) ?? ''
    const error = chatRequestError(snapshot, { kind: 'turn', id: turn })
    await settleFrom(turn, {
      why: 'failed',
      reason: redactFailure(withGatewayRefusalDetail(line, error))
    })
  }
}

async function settleBotRequests(
  { runtime, sessionId, db }: BotRequestChat,
  turnId: string,
  {
    why,
    reason,
    refusedSend = false,
    ended
  }: {
    why: 'ended' | 'failed' | 'failed-continues' | 'held'
    reason?: string
    refusedSend?: boolean
    ended?: TurnEndedVerdict
  }
): Promise<void> {
  // Every chat's turn ends here; only a bot's can be on a request.
  const bot = botOfSession(runtime.parts.bots.records, sessionId)
  if (!bot) {
    return
  }
  const host = await requireStructuredHost(runtime)
  const reads = await host.journalReads(sessionId)
  const { requestIds, noticeIds, turnMailIds, wokenParentIds, workerReports } =
    await readBotTurnRequests(db, reads, {
      botId: bot.id,
      sessionId,
      turnId,
      reportFallback: !refusedSend
    })
  const inheritsRuns = noticeIds.length > 0
  const settle = async (
    ids: readonly string[],
    recovery?: HandoffRecovery
  ): Promise<'stale' | void> => {
    // Questions are decided by the question reconciler (mailbox/questions), from who took them.
    const open = ids.filter((id) => {
      const request = db.botRequests.getBotRequest(id)
      return (
        request?.purpose === 'handoff' && db.botRequestOutcomes.getBotRequestOutcome(id) === null
      )
    })
    if (open.length === 0 && !recovery?.answered?.length) {
      return
    }
    if (why === 'held' || why === 'failed-continues') {
      // The mailbox may be a Run. Save the actual chat and turn that took these requests.
      db.botRequestOutcomes.saveHandoffLimit(open, sessionId, turnId)
      if (why === 'held' && !reason) {
        return
      }
    }
    // The worker snapshot already checked this handoff, including Runs from a replaced Home.
    if (!recovery && botChatWorking(db, sessionId, inheritsRuns)) {
      return
    }
    const handles = why === 'ended' ? chatHandles(sessionId) : []
    const toSettle =
      why === 'ended'
        ? open.filter((id) => {
            const record = botRequestRecord(db, id)
            // While its parent is open, a chain child stays open so its sender waits instead of redoing it.
            if (record?.answersRequest !== undefined && !record.group) {
              return recovery !== undefined && passedOnForEnded(db, id)
            }
            // A parent yields while a linked child request is still open; child settlement wakes it.
            return (
              recovery !== undefined ||
              !db.botRequestOutcomes.hasOpenChildBotRequest({
                fromBotId: bot.id,
                fromHandles: handles,
                parentId: id
              })
            )
          })
        : why === 'held'
          ? open.filter((id) => botRequestRecord(db, id)?.group)
          : open
    if (toSettle.length === 0 && !recovery?.answered?.length) {
      return
    }
    const messages = toSettle.map((id) => db.inbox.getMessageById(id))
    await ensureSenderRecords(runtime, messages)
    const notify = () => {
      // Follow-up mail defers acting-turn parents only; a parent recovered via a child's wake has no
      // child link on a later unrelated turn, so settle it now instead of deferring again.
      const deferActing =
        why === 'ended' &&
        hasDeliverableFollowUpMail(db, sessionMailboxes(db, handles), [
          ...requestIds,
          ...noticeIds,
          ...(recovery?.otherReports ?? [])
        ])
      const old = new Set(recovery?.old)
      const closing: string[] = []
      for (const message of messages) {
        if (message && (!deferActing || wokenParentIds.has(message.id))) {
          if (old.has(message.id)) {
            closing.push(message.id)
            continue
          }
          if (why === 'failed-continues' && tellSenderHeld(runtime, db, message, reason) !== null) {
            continue
          }
          const outcome = why === 'held' ? 'failed-continues' : why
          tellSender(runtime, db, message, 'unanswered', outcome, reason)
        }
      }
      if (closing.length > 0) {
        db.botRequestOutcomes.recordHandoffsUnanswered(closing)
      }
    }
    if (!recovery) {
      notify()
      return
    }
    const { journal } = await host.conversation(sessionId)
    // Keep a new submission from landing between the last journal read and the sender notice.
    return journal.readInOrder(async (latest): Promise<'stale' | void> => {
      if (
        !(await atLatestTurnEnd(latest, turnId, 'recover')) ||
        getStructuredAgentSessionHost() !== host ||
        botOfSession(runtime.parts.bots.records, sessionId)?.id !== bot.id
      ) {
        return
      }
      if (!recovery.current()) {
        return 'stale'
      }
      if (recovery.answered?.length) {
        db.botRequestOutcomes.recordBotHandoffsEnded(recovery.answered)
      }
      notify()
    })
  }
  if (ended?.outcome !== 'success' || ended.awaitingUser === true) {
    await settle(requestIds)
    return
  }
  await finishBotHandoffs(
    db,
    bot.id,
    {
      sessionId,
      turnId,
      reads,
      workerReports,
      requestIds,
      turnMailIds,
      inheritsRuns
    },
    settle
  )
}

export async function recheckBotHandoffs(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  only?: string,
  failedTurn?: string
) {
  const host = getStructuredAgentSessionHost()
  if (!host || db.isClosed) {
    return
  }
  for (const { chat, turn } of db.botRequestOutcomes.listHeldBotHandoffs(only)) {
    await new BotRequestChat(runtime, chat, db, host)
      .follow(turn, failedTurn)
      .catch((error: unknown) => console.warn('[bots] could not check a held handoff', error))
  }
}

/** Run mailboxes this chat coordinated that have no other live coordinator now. */
function ownedRunMailboxes(db: OrchestrationDb, onlyTo: string): Set<string> {
  const rows = db.db
    .prepare(
      `SELECT h.run_id AS run_id
         FROM run_coordinator_handles h
         JOIN runs r ON r.id = h.run_id
        WHERE h.terminal_handle = ?
          AND (r.coordinator_orca_session_id IS NULL OR r.coordinator_orca_session_id = ?)`
    )
    .all(`${ORCA_SESSION_ADDRESS_PREFIX}${onlyTo}`, onlyTo)
  return new Set(
    rows.flatMap((row) => (typeof row.run_id === 'string' ? [`run:${row.run_id}`] : []))
  )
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
    const db = runtime.parts.orchestration.getOrchestrationDb()
    const matchesTarget = (message: MessageRow) => !onlyTo || message.to_handle.endsWith(onlyTo)
    const unread = db.botRequestOutcomes
      .listUnreadBotRequests(botId)
      .filter(({ message }) => matchesTarget(message))
    // A question is dropped as a take: the reconciler tells its asker, and retries an asker it
    // can't verify yet. One being handed to the chat now is taken unread; a handover that still
    // reaches the chat reads it, and a later answer still lands.
    for (const { request, message } of unread) {
      if (request.purpose === 'question') {
        runLifecycleWriteTransaction(db.db, 'drop_bot_question', () => {
          const dropped: MailTaker = { kind: 'dropped', why }
          if (db.structuredMailSends.getStructuredMailSendsForMessages([message.id]).length === 0) {
            db.inbox.markAsRead([message.id], dropped)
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
    // A pause's Stop ends the turn, which settles a handoff it had read, and workers go on; so only
    // terminal chat/bot drops settle read-but-unanswered handoffs here.
    if (why !== 'paused') {
      const ownedRuns = onlyTo ? ownedRunMailboxes(db, onlyTo) : null
      for (const { message } of db.botRequestOutcomes.listOpenBotHandoffs(botId)) {
        const ownedRunRead = Boolean(message.read) && Boolean(ownedRuns?.has(message.to_handle))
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
        wasRead ? () => {} : () => db.inbox.markAsRead([message.id], { kind: 'dropped', why }),
        wasRead
      )
    }
  } catch (error) {
    // The change itself stands; only the senders go untold.
    console.warn('[bots] could not tell senders of dropped bot requests', error)
  }
  // A paused or deleted bot's chat no longer takes mail: a question it read waits on nothing now.
  runtime.parts.bots.questionReconciler?.decideAll()
}
