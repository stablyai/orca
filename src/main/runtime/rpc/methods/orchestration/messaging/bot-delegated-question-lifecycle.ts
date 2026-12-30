// Lifecycle continuations for delegated task questions: unresolved-hop advancement, deleted-bot
// handoff preservation, startup recovery of stranded rows, cancellation, and owner-answer settling.
import type { BotRequestNoticeWhy } from '../../../../../bots/requests/bot-request-view'
import type { DelegatedQuestionHopNote } from '../../../../../bots/requests/delegated-question-types'
import {
  parseDelegatedQuestionAsk,
  parseDelegatedQuestionHopNotes,
  parseDelegatedQuestionImages,
  parseDelegatedQuestionStringList
} from '../../../../orchestration/db/bot-requests/delegated-question-store'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import {
  resolveDelegatedTargetSession,
  resolveNextAvailableDelegationHop
} from './bot-delegated-question-chain'
import {
  admitDelegatedQuestionHopMail,
  claimDelegatedQuestionAttachments,
  completeStrandedEscalatedNeedsYou,
  delegatedBotNameOf,
  escalateDelegatedQuestionOnce,
  isItemStillWaitingForDelegatedQuestion,
  settleActiveDelegatedHopMessage
} from './bot-delegated-question-escalation'
import { buildDelegatedQuestionWaitNote } from './bot-delegated-question-format'

const pendingResolutions = new Set<Promise<void>>()

/** Tracks async unresolved-hop resolutions triggered from synchronous QuestionReconciler writes. */
export function scheduleDelegatedQuestionHopUnresolved(
  runtime: OrcaRuntimeService,
  dqId: string,
  messageId: string,
  why: BotRequestNoticeWhy,
  reason?: string
): void {
  const work = Promise.resolve()
    .then(() => handleDelegatedQuestionHopUnresolved(runtime, dqId, messageId, why, reason))
    .catch((error: unknown) => {
      console.warn('[bots] failed to advance/escalate unresolved delegated question', error)
    })
    .finally(() => {
      pendingResolutions.delete(work)
    })
  pendingResolutions.add(work)
}

/** Resolves once all scheduled unresolved-hop continuations settle; used by tests and shutdown. */
export async function flushPendingDelegatedQuestionResolutions(): Promise<void> {
  while (pendingResolutions.size > 0) {
    await Promise.all(pendingResolutions)
  }
}

/** Handles an unresolved hop (`unanswered` / `dropped` / stuck Retry card): auto-advances up the
 *  delegation chain or escalates once to `Needs you`. Silence is NEVER consent. */
export async function handleDelegatedQuestionHopUnresolved(
  runtime: OrcaRuntimeService,
  dqId: string,
  messageId: string,
  why: BotRequestNoticeWhy,
  reason?: string
): Promise<void> {
  const db = runtime.parts.orchestration.getOrchestrationDb()
  const dq = db.delegatedQuestions.get(dqId)
  if (!dq || dq.status !== 'routing' || dq.current_message_id !== messageId) {
    return
  }
  const store = runtime.parts.bots.botItems.store()
  const item = await store.get(dq.origin_item_uid)
  if (!isItemStillWaitingForDelegatedQuestion(item, dq)) {
    const canceled = db.delegatedQuestions.cancelById(dq.id)
    if (canceled) {
      settleActiveDelegatedHopMessage(db, canceled.current_message_id)
    }
    return
  }
  const currentBotName = delegatedBotNameOf(runtime, dq.current_bot_id)
  const isUnanswered = why === 'ended' || why === 'failed' || why === 'failed-continues'
  const noteDetail =
    why === 'ended'
      ? 'ended turn without replying'
      : why === 'failed' || why === 'failed-continues'
        ? reason || 'turn failed before replying'
        : reason || `request ${why}`
  const updatedNotes: DelegatedQuestionHopNote[] = [
    ...parseDelegatedQuestionHopNotes(dq.hop_notes_json),
    {
      botId: dq.current_bot_id ?? 'unknown',
      botName: currentBotName,
      action: isUnanswered ? 'unanswered' : 'unavailable',
      note: noteDetail
    }
  ]

  const next = await resolveNextAvailableDelegationHop(runtime, db, store, {
    originItemUid: dq.origin_item_uid,
    currentBotId: dq.current_bot_id,
    currentChatId: dq.current_chat_id,
    currentHandoffId: dq.current_handoff_id,
    visitedBots: parseDelegatedQuestionStringList(dq.visited_bots_json),
    visitedHandoffs: parseDelegatedQuestionStringList(dq.visited_handoffs_json),
    hopCount: dq.hop_count,
    hopNotes: updatedNotes,
    exhaustedReason: isUnanswered ? 'unanswered' : 'delegator_unavailable'
  })
  if (next.kind === 'escalate') {
    await escalateDelegatedQuestionOnce(runtime, dq.id, next.reason, {
      hopNotes: next.hopNotes,
      expectedMessageId: messageId
    })
    return
  }

  const originBot = runtime.parts.bots.records.list().find((entry) => entry.id === dq.origin_bot_id)
  const originSession =
    (originBot
      ? (await resolveDelegatedTargetSession(runtime, originBot, dq.origin_chat_id))?.sessionId
      : null) ?? dq.origin_chat_id
  const images = parseDelegatedQuestionImages(dq.images_json)
  await claimDelegatedQuestionAttachments(next.targetSessionId, dq.blocker, images)

  const mail = db.delegatedQuestions.runAtomic('delegated_question_unresolved_advance', () => {
    const fresh = db.delegatedQuestions.get(dq.id)
    if (!fresh || fresh.status !== 'routing' || fresh.current_message_id !== messageId) {
      return null
    }
    const admitted = admitDelegatedQuestionHopMail({
      runtime,
      db,
      dq: fresh,
      originItemTitle: item.title,
      originSessionId: originSession,
      targetBot: next.targetBot,
      targetSessionId: next.targetSessionId,
      hopCount: next.hopCount,
      hopNotes: next.hopNotes,
      canForwardUp: next.canForwardUp,
      upstreamBotName: next.upstreamBotName,
      ask: parseDelegatedQuestionAsk(fresh.ask_json),
      images
    })
    const updated = db.delegatedQuestions.setCurrentHop(fresh.id, {
      expectedMessageId: messageId,
      currentBotId: next.targetBot.id,
      currentChatId: next.targetChatRoot,
      currentHandoffId: next.handoffRequestId,
      currentMessageId: admitted.id,
      visitedBots: next.visitedBots,
      visitedHandoffs: next.visitedHandoffs,
      hopCount: next.hopCount,
      hopNotes: next.hopNotes
    })
    if (!updated) {
      throw new Error('delegated_question_hop_cas_mismatch')
    }
    return admitted
  })
  if (!mail) {
    return
  }
  await store.updateDelegatedWaitNote(
    item.uid,
    buildDelegatedQuestionWaitNote(next.targetBot.name),
    { kind: 'bot', botId: item.ownerBotId, chatId: item.chatId }
  )
  const refreshed = (await store.get(item.uid)) ?? item
  runtime.parts.bots.botItems.changed([refreshed])
  runtime.parts.mail.notifyMessageArrived(mail.to_handle, 'question')
}

/** Advances or escalates any routing delegated questions held by `botId` BEFORE its orchestration
 *  lineage rows are pruned during bot deletion. */
export async function advanceDelegatedQuestionsForDeletedBot(
  runtime: OrcaRuntimeService,
  botId: string
): Promise<void> {
  const db = runtime.parts.orchestration.getExistingOrchestrationDb()
  if (!db) {
    return
  }
  for (const dq of db.delegatedQuestions.listRoutingByCurrentBot(botId)) {
    try {
      if (dq.current_message_id) {
        settleActiveDelegatedHopMessage(db, dq.current_message_id)
        await handleDelegatedQuestionHopUnresolved(
          runtime,
          dq.id,
          dq.current_message_id,
          'deleted',
          'delegator bot was deleted'
        )
      } else {
        await escalateDelegatedQuestionOnce(runtime, dq.id, 'delegator_unavailable')
      }
    } catch (error) {
      console.warn('[bots] failed to advance delegated question for deleted bot', error)
    }
  }
}

/** Startup recovery sweep for routing rows whose hop never bound or already settled as
 *  unanswered/dropped, plus escalated rows whose Needs you write was interrupted before attaching. */
export async function recoverStrandedDelegatedQuestions(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb
): Promise<void> {
  for (const row of db.delegatedQuestions.listStrandedForRecovery()) {
    if (row.status === 'escalated_needs_you') {
      await completeStrandedEscalatedNeedsYou(runtime, row)
    } else if (row.current_message_id === null) {
      await escalateDelegatedQuestionOnce(runtime, row.id, 'unanswered')
    } else {
      const why: BotRequestNoticeWhy = row.hop_outcome === 'dropped' ? 'withdrawn' : 'ended'
      await handleDelegatedQuestionHopUnresolved(
        runtime,
        row.id,
        row.current_message_id,
        why,
        'recovered after restart'
      )
    }
  }
}

/** Cancels open delegated questions for an item (on status change, close, or reassign) and settles hops. */
export function cancelDelegatedQuestionsForItem(
  runtime: OrcaRuntimeService,
  originItemUid: string
): void {
  const db = runtime.parts.orchestration.getExistingOrchestrationDb()
  if (!db) {
    return
  }
  for (const canceled of db.delegatedQuestions.cancelByOriginItem(originItemUid)) {
    settleActiveDelegatedHopMessage(db, canceled.current_message_id)
  }
}

/** Cancels open delegated questions originated by a deleted bot and settles active hops. */
export function cancelDelegatedQuestionsForOriginBot(
  runtime: OrcaRuntimeService,
  originBotId: string
): void {
  const db = runtime.parts.orchestration.getExistingOrchestrationDb()
  if (!db) {
    return
  }
  for (const canceled of db.delegatedQuestions.cancelByOriginBot(originBotId)) {
    settleActiveDelegatedHopMessage(db, canceled.current_message_id)
  }
}

/** Marks any escalated Needs you delegated question on `originItemUid` as answered by the owner. */
export function markDelegatedQuestionAnsweredByOwner(
  runtime: OrcaRuntimeService,
  originItemUid: string,
  answerBody?: string
): void {
  const db =
    runtime.parts.orchestration.getExistingOrchestrationDb() ??
    runtime.parts.orchestration.getOrchestrationDb()
  db.delegatedQuestions.recordOwnerAnswer(originItemUid, answerBody)
}
