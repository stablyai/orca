// Handles `orchestration.reply` (`answer` | `forward` | `escalate`) for routed delegated task
// questions, enforcing fail-closed bot caller authorization, single-delivery bot answers
// (`ownerSourced: false`), cycle-safe hop forwarding, and rejection of late bot replies.
import { BOT_ITEM_LIMITS, isOpenBotItemStatus } from '#shared/bots/items/bot-items'
import type { BotItemRecord } from '../../../../../bots/items/bot-items-schema'
import {
  formatOrcaSessionAddress,
  isOrcaSessionId
} from '#shared/agent-session/identity/orca-session-address'
import { ORCA_SESSION_ADDRESS_PREFIX } from '#shared/agent-session/identity/orca-session-address-prefix'
import { replySubject } from '#shared/orchestration/mailbox/reply-subject'
import { botOfSession } from '../../../../../bots/chats/bot-session-tabs'
import { delegatedAnswerView } from '../../../../../bots/requests/bot-request-view'
import type { DelegatedQuestionHopNote } from '../../../../../bots/requests/delegated-question-types'
import {
  parseDelegatedQuestionAsk,
  parseDelegatedQuestionHopNotes,
  parseDelegatedQuestionImages,
  parseDelegatedQuestionStringList
} from '../../../../orchestration/db/bot-requests/delegated-question-store'
import type { MessageRow } from '../../../../orchestration/db/orchestration-records'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import {
  resolveDelegatedTargetSession,
  resolveNextAvailableDelegationHop
} from './bot-delegated-question-chain'
import {
  buildDelegatedQuestionWaitNote,
  clipPreservingAttachmentRefs
} from './bot-delegated-question-format'
import {
  admitDelegatedQuestionHopMail,
  claimDelegatedQuestionAttachments,
  delegatedBotNameOf,
  escalateDelegatedQuestionOnce
} from './bot-delegated-question-escalation'
import { botRequestRecord } from './bot-request-record'
import { exposeMessage } from './mailbox-message-receipt'
import { recordReceiptBeforeNudge } from './mutation-replay-nudge'

export function delegatedQuestionIdForMessage(
  db: OrchestrationDb,
  messageId: string
): string | null {
  const record = botRequestRecord(db, messageId)
  if (record?.delegatedQuestion?.id) {
    return record.delegatedQuestion.id
  }
  return db.delegatedQuestions.getByCurrentMessageId(messageId)?.id ?? null
}

type DelegatedReplyContext = {
  runtime: OrcaRuntimeService
  db: OrchestrationDb
  original: MessageRow
  dq: NonNullable<ReturnType<OrchestrationDb['delegatedQuestions']['get']>>
  store: ReturnType<OrcaRuntimeService['parts']['bots']['botItems']['store']>
  originItem: BotItemRecord | null
  originTitle: string
  currentBotId: string
  currentBotName: string
  currentChatRoot: string
  callerSessionId: string
  trimmedBody: string | undefined
  recordMutationReceipt: ((receipt: unknown) => void) | undefined
}

type DelegatedReplyResult = {
  message: ReturnType<typeof exposeMessage> | { id: string }
  next?: string
}

async function handleDelegatedEscalate(ctx: DelegatedReplyContext): Promise<DelegatedReplyResult> {
  const { runtime, original, dq, currentBotId, currentBotName, trimmedBody } = ctx
  const hopNotes: DelegatedQuestionHopNote[] = [
    ...parseDelegatedQuestionHopNotes(dq.hop_notes_json),
    {
      botId: currentBotId,
      botName: currentBotName,
      action: 'escalated',
      ...(trimmedBody ? { note: trimmedBody } : {})
    }
  ]
  const escalated = await escalateDelegatedQuestionOnce(runtime, dq.id, 'bot_escalated', {
    hopNotes,
    expectedMessageId: original.id,
    answerMessageId: original.id
  })
  if (!escalated) {
    throw new OrchestrationError(
      'already_answered',
      `Delegated question on item ${dq.origin_item_number} was already resolved, canceled, or escalated.`,
      { effectsApplied: false }
    )
  }
  return {
    message: { id: original.id },
    next: `Escalated delegated question once to Needs you on item ${dq.origin_item_number}.`
  }
}

async function handleDelegatedForward(ctx: DelegatedReplyContext): Promise<DelegatedReplyResult> {
  const {
    runtime,
    db,
    original,
    dq,
    store,
    originItem,
    originTitle,
    currentBotId,
    currentBotName,
    trimmedBody,
    recordMutationReceipt
  } = ctx
  const hopNotes: DelegatedQuestionHopNote[] = [
    ...parseDelegatedQuestionHopNotes(dq.hop_notes_json),
    {
      botId: currentBotId,
      botName: currentBotName,
      action: 'forwarded',
      ...(trimmedBody ? { note: trimmedBody } : {})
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
    hopNotes
  })
  if (next.kind === 'escalate') {
    const escalated = await escalateDelegatedQuestionOnce(runtime, dq.id, next.reason, {
      hopNotes: next.hopNotes,
      expectedMessageId: original.id,
      answerMessageId: original.id
    })
    if (!escalated) {
      throw new OrchestrationError(
        'already_answered',
        `Delegated question on item ${dq.origin_item_number} was already resolved, canceled, or escalated.`,
        { effectsApplied: false }
      )
    }
    return {
      message: { id: original.id },
      next: `No further delegator available (${next.reason}); escalated once to Needs you on item ${dq.origin_item_number}.`
    }
  }
  const originBot = runtime.parts.bots.records.list().find((entry) => entry.id === dq.origin_bot_id)
  const originSession =
    (originBot
      ? (await resolveDelegatedTargetSession(runtime, originBot, dq.origin_chat_id))?.sessionId
      : null) ?? dq.origin_chat_id
  const images = parseDelegatedQuestionImages(dq.images_json)
  await claimDelegatedQuestionAttachments(next.targetSessionId, dq.blocker, images)

  const forwardedMail = db.delegatedQuestions.runAtomic('delegated_question_forward_hop', () => {
    const fresh = db.delegatedQuestions.get(dq.id)
    if (!fresh || fresh.status !== 'routing' || fresh.current_message_id !== original.id) {
      throw new OrchestrationError(
        'already_answered',
        'This delegated question was already resolved.',
        { effectsApplied: false }
      )
    }
    db.botRequestOutcomes.recordBotAnswer(original.id)
    db.inbox.markAsRead([original.id], { kind: 'reply' })
    const mail = admitDelegatedQuestionHopMail({
      runtime,
      db,
      dq: fresh,
      originItemTitle: originTitle,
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
      expectedMessageId: original.id,
      currentBotId: next.targetBot.id,
      currentChatId: next.targetChatRoot,
      currentHandoffId: next.handoffRequestId,
      currentMessageId: mail.id,
      visitedBots: next.visitedBots,
      visitedHandoffs: next.visitedHandoffs,
      hopCount: next.hopCount,
      hopNotes: next.hopNotes
    })
    if (!updated) {
      throw new OrchestrationError(
        'already_answered',
        'This delegated question was already resolved.',
        { effectsApplied: false }
      )
    }
    return mail
  })
  if (
    originItem &&
    isOpenBotItemStatus(originItem.status) &&
    originItem.ownerBotId === dq.origin_bot_id &&
    originItem.assigneeKind !== 'owner'
  ) {
    await store.updateDelegatedWaitNote(
      originItem.uid,
      buildDelegatedQuestionWaitNote(next.targetBot.name),
      { kind: 'bot', botId: originItem.ownerBotId, chatId: originItem.chatId }
    )
    const updated = (await store.get(originItem.uid)) ?? originItem
    runtime.parts.bots.botItems.changed([updated])
  }
  const receipt = {
    message: exposeMessage(forwardedMail),
    next: `Forwarded delegated question to ${next.targetBot.name}.`
  }
  return recordReceiptBeforeNudge(recordMutationReceipt, receipt, () =>
    runtime.parts.mail.notifyMessageArrived(forwardedMail.to_handle, 'question')
  )
}

async function handleDelegatedAnswer(ctx: DelegatedReplyContext): Promise<DelegatedReplyResult> {
  const {
    runtime,
    db,
    original,
    dq,
    store,
    originItem,
    originTitle,
    currentBotId,
    currentBotName,
    currentChatRoot,
    callerSessionId,
    trimmedBody,
    recordMutationReceipt
  } = ctx
  if (!trimmedBody) {
    throw new OrchestrationError('invalid_argument', 'Missing --body', { effectsApplied: false })
  }
  const originBot = runtime.parts.bots.records.list().find((entry) => entry.id === dq.origin_bot_id)
  const originTarget = originBot
    ? await resolveDelegatedTargetSession(runtime, originBot, dq.origin_chat_id)
    : null
  const replyToHandle = originTarget
    ? isOrcaSessionId(originTarget.sessionId)
      ? formatOrcaSessionAddress(originTarget.sessionId)
      : `${ORCA_SESSION_ADDRESS_PREFIX}${originTarget.sessionId}`
    : original.from_handle
  // Always derive sender from the host-verified caller session (never caller-supplied `--from`).
  const replyFrom = isOrcaSessionId(callerSessionId)
    ? formatOrcaSessionAddress(callerSessionId)
    : original.to_handle

  const replyMessage = db.delegatedQuestions.runAtomic('delegated_question_bot_answer', () => {
    const claimed = db.delegatedQuestions.recordBotAnswer(dq.id, {
      expectedMessageId: original.id,
      answerBotId: currentBotId,
      answerBody: trimmedBody
    })
    if (!claimed.claimed) {
      throw new OrchestrationError(
        'already_answered',
        `Delegated question on item ${dq.origin_item_number} was already resolved or escalated. No duplicate reply was delivered.`,
        { effectsApplied: false }
      )
    }
    db.botRequestOutcomes.recordBotAnswer(original.id)
    db.inbox.markAsRead([original.id], { kind: 'reply' })
    const view = delegatedAnswerView({
      answererName: currentBotName,
      originItemNumber: dq.origin_item_number,
      originItemTitle: originTitle
    })
    return db.messages.insertMessage({
      from: replyFrom,
      to: replyToHandle,
      subject: replySubject(original.subject),
      body: trimmedBody,
      threadId: original.thread_id ?? original.id,
      replyTo: original.id,
      aboutRequest: original.id,
      orcaAuthored: 'bot-answer',
      payload: JSON.stringify({
        requestId: original.id,
        delegatedQuestionId: dq.id,
        ownerSourced: false,
        botAnswer: view
      })
    })
  })

  if (
    originItem &&
    isOpenBotItemStatus(originItem.status) &&
    originItem.ownerBotId === dq.origin_bot_id &&
    originItem.assigneeKind !== 'owner'
  ) {
    const itemCommentBody = clipPreservingAttachmentRefs(trimmedBody, BOT_ITEM_LIMITS.text)
    try {
      await store.recordDelegatedBotAnswer(originItem.uid, {
        delegatedQuestionId: dq.id,
        answerBody: itemCommentBody,
        answererBotId: currentBotId,
        answererChatId: currentChatRoot,
        answererName: currentBotName
      })
      const updated = (await store.get(originItem.uid)) ?? originItem
      runtime.parts.bots.botItems.changed([updated])
    } catch (error) {
      // orchestration.sqlite has already committed the reply; never suppress receipt/wake on a
      // secondary bot-items.sqlite failure.
      console.warn('[bots] failed to record delegated bot answer on originating item', error)
    }
  }

  const receipt = {
    message: exposeMessage(replyMessage),
    next: `Answered delegated question on item ${dq.origin_item_number} for ${delegatedBotNameOf(runtime, dq.origin_bot_id)}.`
  }
  return recordReceiptBeforeNudge(recordMutationReceipt, receipt, () =>
    runtime.parts.mail.notifyMessageArrived(replyMessage.to_handle, replyMessage.type)
  )
}

/** Handles `orchestration.reply` (`answer` | `forward` | `escalate`) on a routed delegated question. */
export async function handleDelegatedQuestionReply(args: {
  runtime: OrcaRuntimeService
  db: OrchestrationDb
  original: MessageRow
  dqId: string
  action: 'answer' | 'forward' | 'escalate'
  body?: string
  callerSessionId?: string
  recordMutationReceipt?: (receipt: unknown) => void
}): Promise<DelegatedReplyResult> {
  const { runtime, db, original, dqId, action } = args
  const dq = db.delegatedQuestions.get(dqId)
  if (!dq) {
    throw new OrchestrationError('not_found', `Delegated question ${dqId} was not found.`, {
      effectsApplied: false
    })
  }
  // Fail-closed authorization FIRST (before exposing settled-state details): only a host-verified
  // session belonging to the addressee bot of `original.id` (or `dq.current_bot_id`) may reply.
  const callerBot = args.callerSessionId
    ? botOfSession(runtime.parts.bots.records, args.callerSessionId)
    : null
  const addresseeBotId = botRequestRecord(db, original.id)?.toBotId ?? dq.current_bot_id
  if (!args.callerSessionId || !addresseeBotId || callerBot?.id !== addresseeBotId) {
    throw new OrchestrationError(
      'forbidden',
      `Only ${delegatedBotNameOf(runtime, addresseeBotId)} can reply to, forward, or escalate ${original.id}.`,
      { effectsApplied: false }
    )
  }
  if (dq.status !== 'routing' || dq.current_message_id !== original.id) {
    const message =
      dq.status === 'escalated_needs_you'
        ? `Delegated question on item ${dq.origin_item_number} was already escalated to your owner on Needs you. No reply was delivered and Needs you was not changed.`
        : dq.status === 'answered_by_bot' || dq.status === 'answered_by_owner'
          ? `Delegated question on item ${dq.origin_item_number} was already answered. No duplicate reply was delivered.`
          : `Delegated question hop ${original.id} is no longer active. No reply was delivered.`
    throw new OrchestrationError('already_answered', message, { effectsApplied: false })
  }
  if (!dq.current_bot_id || callerBot.id !== dq.current_bot_id) {
    throw new OrchestrationError(
      'forbidden',
      `Only ${delegatedBotNameOf(runtime, dq.current_bot_id)} can reply to, forward, or escalate ${original.id}.`,
      { effectsApplied: false }
    )
  }

  const store = runtime.parts.bots.botItems.store()
  const originItem = await store.get(dq.origin_item_uid)
  const ctx: DelegatedReplyContext = {
    runtime,
    db,
    original,
    dq,
    store,
    originItem,
    originTitle: originItem?.title ?? `item ${dq.origin_item_number}`,
    currentBotId: dq.current_bot_id,
    currentBotName: delegatedBotNameOf(runtime, dq.current_bot_id),
    currentChatRoot:
      runtime.parts.bots.botItems?.chatRootOf(args.callerSessionId) ??
      dq.current_chat_id ??
      args.callerSessionId,
    callerSessionId: args.callerSessionId,
    trimmedBody: args.body?.trim() || undefined,
    recordMutationReceipt: args.recordMutationReceipt
  }
  if (action === 'escalate') {
    return handleDelegatedEscalate(ctx)
  }
  if (action === 'forward') {
    return handleDelegatedForward(ctx)
  }
  return handleDelegatedAnswer(ctx)
}
