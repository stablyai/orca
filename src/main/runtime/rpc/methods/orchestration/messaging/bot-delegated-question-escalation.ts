// Hop delivery, attachment claiming, and single-surface Needs you escalation helpers for delegated
// task questions.
import { AGENT_SESSION_ATTACHMENTS_DIR_NAME } from '#shared/agent-session/agent-session-attachments'
import type { BotItemAsk } from '#shared/bots/items/bot-item-ask'
import type { BotItemCommentImage } from '#shared/bots/items/bot-items'
import {
  formatOrcaSessionAddress,
  isOrcaSessionId
} from '#shared/agent-session/identity/orca-session-address'
import { ORCA_SESSION_ADDRESS_PREFIX } from '#shared/agent-session/identity/orca-session-address-prefix'
import type { BotRequestAsker } from '#shared/bots/access/bot-acts-for'
import { runtimeBotOwnerNotice } from '../../../../../bots/automations/bot-could-not-finish'
import { claimItemMailUploads } from '../../../../../bots/items/bot-item-attachment-claims'
import { botItemCommentAttachmentBody } from '../../../../../bots/items/bot-item-comment-attachment-body'
import { noteBotItemWrite } from '../../../../../bots/items/bot-item-chat-notes'
import { BotItemError } from '../../../../../bots/items/bot-item-error'
import {
  askingMove,
  notifyBotItemQuestion
} from '../../../../../bots/items/bot-item-question-notice'
import type { BotItemRecord } from '../../../../../bots/items/bot-items-schema'
import {
  botRequestPayload,
  type BotRequestRecord
} from '../../../../../bots/requests/bot-request-view'
import type {
  DelegatedQuestionEscalationReason,
  DelegatedQuestionHopNote
} from '../../../../../bots/requests/delegated-question-types'
import { agentSessionAttachmentReferences } from '../../../../../native-chat/agent-session-attachments/agent-session-attachment-references'
import {
  getAgentSessionAttachmentClaimer,
  getAgentSessionAttachmentStore
} from '../../../../../native-chat/agent-session-attachments/agent-session-attachment-store-registry'
import { generateId } from '../../../../orchestration/db/generated-id'
import {
  parseDelegatedQuestionImages,
  type DelegatedQuestionRow
} from '../../../../orchestration/db/bot-requests/delegated-question-store'
import type { MessageRow } from '../../../../orchestration/db/orchestration-records'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import {
  buildDelegatedQuestionMailBody,
  buildEscalatedNeedsYouContent
} from './bot-delegated-question-format'
import { botRequestRecord } from './bot-request-record'

export function delegatedBotNameOf(runtime: OrcaRuntimeService, botId: string | null): string {
  if (!botId) {
    return 'delegating bot'
  }
  return runtime.parts.bots.records.list().find((entry) => entry.id === botId)?.name ?? botId
}

/** True only while the originating item is still `waiting` on its original bot (not moved or reassigned). */
export function isItemStillWaitingForDelegatedQuestion(
  item: BotItemRecord | null,
  dq: Pick<DelegatedQuestionRow, 'origin_bot_id'>
): item is BotItemRecord {
  return (
    item !== null &&
    item.status === 'waiting' &&
    item.ownerBotId === dq.origin_bot_id &&
    item.assigneeKind !== 'owner'
  )
}

export function settleActiveDelegatedHopMessage(
  db: OrchestrationDb,
  messageId: string | null
): void {
  if (!messageId) {
    return
  }
  db.botRequestOutcomes.recordBotRequestOutcome(messageId, 'dropped')
  db.inbox.markAsRead([messageId], { kind: 'orca' })
}

/** Claims referenced attachment upload IDs (images + `@path` refs in blocker) for a hop chat. */
export async function claimDelegatedQuestionAttachments(
  targetSessionId: string,
  blocker: string,
  images: readonly Pick<BotItemCommentImage, 'path'>[]
): Promise<void> {
  const store = getAgentSessionAttachmentStore()
  const claim = getAgentSessionAttachmentClaimer()
  if (!store || !claim) {
    return
  }
  if (images.length === 0 && !blocker.toLowerCase().includes(AGENT_SESSION_ATTACHMENTS_DIR_NAME)) {
    return
  }
  const body = botItemCommentAttachmentBody(blocker, images)
  if (agentSessionAttachmentReferences(store.rootDir, body).size === 0) {
    return
  }
  await claimItemMailUploads(claim, store.rootDir, targetSessionId, body, new Set()).catch(
    (error: unknown) => {
      console.warn('[bots] could not claim delegated question attachments for hop chat', error)
    }
  )
}

export function admitDelegatedQuestionHopMail(input: {
  runtime: OrcaRuntimeService
  db: OrchestrationDb
  dq: DelegatedQuestionRow
  originItemTitle: string
  originSessionId: string
  targetBot: { id: string; name: string }
  targetSessionId: string
  hopCount: number
  hopNotes: readonly DelegatedQuestionHopNote[]
  canForwardUp: boolean
  upstreamBotName?: string
  ask?: BotItemAsk
  images?: readonly BotItemCommentImage[]
}): MessageRow {
  const { runtime, db, dq } = input
  const originBotName = delegatedBotNameOf(runtime, dq.origin_bot_id)
  const originHandoffRecord = dq.origin_handoff_id
    ? botRequestRecord(db, dq.origin_handoff_id)
    : null
  const askers: BotRequestAsker[] = originHandoffRecord?.askers ?? [{ kind: 'owner' }]
  const messageId = generateId('msg')
  const toAddress = (sessionId: string): string =>
    isOrcaSessionId(sessionId)
      ? formatOrcaSessionAddress(sessionId)
      : `${ORCA_SESSION_ADDRESS_PREFIX}${sessionId}`
  const from = toAddress(input.originSessionId)
  const to = toAddress(input.targetSessionId)
  const subject = `Delegated question on item ${dq.origin_item_number}: ${input.originItemTitle}`
  const body = buildDelegatedQuestionMailBody({
    originBotName,
    originItemNumber: dq.origin_item_number,
    originItemTitle: input.originItemTitle,
    goal: dq.goal,
    blocker: dq.blocker,
    ask: input.ask,
    hopNotes: input.hopNotes
  })
  const record: BotRequestRecord = {
    item: dq.origin_item_uid,
    fromBotId: dq.origin_bot_id,
    fromBotName: originBotName,
    toBotId: input.targetBot.id,
    toBotName: input.targetBot.name,
    purpose: 'question',
    depth: input.hopCount,
    askers,
    askedBy: originHandoffRecord?.askedBy ?? askers,
    request: originHandoffRecord?.request ?? null,
    conversation: null,
    delegatedQuestion: {
      id: dq.id,
      originItemUid: dq.origin_item_uid,
      originItemNumber: dq.origin_item_number,
      originItemTitle: input.originItemTitle,
      originBotId: dq.origin_bot_id,
      originBotName,
      goal: dq.goal,
      blocker: dq.blocker,
      ...(input.ask ? { ask: input.ask } : {}),
      hopCount: input.hopCount,
      hopNotes: [...input.hopNotes],
      canForwardUp: input.canForwardUp,
      ...(input.upstreamBotName ? { upstreamBotName: input.upstreamBotName } : {})
    }
  }
  const imagePaths = (input.images ?? []).map((image) => image.path)
  const payload = botRequestPayload(record, messageId, from, imagePaths)
  const admission = db.botRequests.admitBotRequest({
    rootKey: `dq:${dq.id}`,
    fromBotId: dq.origin_bot_id,
    toBotId: input.targetBot.id,
    purpose: 'question',
    depth: input.hopCount,
    record: JSON.stringify(record),
    message: {
      id: messageId,
      from,
      to,
      subject,
      body,
      type: 'question',
      payload,
      orcaAuthored: 'bot-request'
    }
  })
  if (admission.kind !== 'sent') {
    throw new BotItemError('invalid_argument', 'Could not deliver delegated question hop.')
  }
  return admission.message
}

async function applyEscalatedNeedsYouWrite(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  dq: DelegatedQuestionRow,
  item: BotItemRecord
): Promise<boolean> {
  const store = runtime.parts.bots.botItems.store()
  const bots = runtime.parts.bots.records.list()
  const enriched = buildEscalatedNeedsYouContent(dq, item.title, bots)
  const images = parseDelegatedQuestionImages(dq.images_json)
  const originActor = { kind: 'bot' as const, botId: item.ownerBotId, chatId: item.chatId }
  let outcome: Awaited<ReturnType<typeof store.set>>
  try {
    outcome = await store.set(
      item.uid,
      {
        expectedVersion: item.version,
        status: 'needs_you',
        ...enriched,
        ...(images.length > 0 ? { images } : {})
      },
      originActor
    )
  } catch (error) {
    if (error instanceof BotItemError && error.code === 'item_changed') {
      db.delegatedQuestions.cancelById(dq.id)
      return false
    }
    throw error
  }
  db.delegatedQuestions.attachNeedsYouEvent(dq.id, item.uid, outcome.eventId)

  const updated = (await store.get(item.uid)) ?? item
  runtime.parts.bots.botItems.numbers?.saw(updated.number)
  runtime.parts.bots.botItems.changed([updated])
  if (outcome.asked) {
    runtime.parts.bots.botChangeNotices?.hurry()
  }
  const [view] = await runtime.parts.bots.botItems.views([updated])
  if (outcome.eventId !== null && view) {
    const write = await noteBotItemWrite(store, item.chatId, updated, outcome.eventId, view.links)
    const later = askingMove(write) ? await store.events(updated.uid, outcome.eventId, 16) : []
    if (!later.some((event) => event.kind === 'status')) {
      const owner = bots.find((bot) => bot.id === updated.ownerBotId)
      notifyBotItemQuestion(
        runtimeBotOwnerNotice(runtime),
        owner,
        view,
        write,
        updated.actsForAccounts
      )
    }
  }
  return true
}

/**
 * Escalates a `routing` delegated question AT MOST ONCE onto its originating item (`Needs you`),
 * atomically settling/answering the active hop and preserving `BotItemAsk` verbatim.
 */
export async function escalateDelegatedQuestionOnce(
  runtime: OrcaRuntimeService,
  dqId: string,
  reason: DelegatedQuestionEscalationReason,
  options?: {
    hopNotes?: readonly DelegatedQuestionHopNote[]
    expectedMessageId?: string
    /** When escalating from `orchestration.reply`, mark this hop `'answered'` inside the claim tx. */
    answerMessageId?: string
  }
): Promise<boolean> {
  const db = runtime.parts.orchestration.getOrchestrationDb()
  const existing = db.delegatedQuestions.get(dqId)
  if (!existing || existing.status !== 'routing') {
    return false
  }
  const store = runtime.parts.bots.botItems.store()
  const preItem = await store.get(existing.origin_item_uid)
  if (!isItemStillWaitingForDelegatedQuestion(preItem, existing)) {
    const canceled = db.delegatedQuestions.cancelById(existing.id)
    if (canceled) {
      settleActiveDelegatedHopMessage(db, canceled.current_message_id)
    }
    return false
  }

  const dq = db.delegatedQuestions.runAtomic('delegated_question_claim_escalation', () => {
    const claim = db.delegatedQuestions.claimEscalation(dqId, {
      reason,
      hopNotes: options?.hopNotes,
      expectedMessageId: options?.expectedMessageId
    })
    if (!claim.claimed || !claim.row) {
      return null
    }
    if (options?.answerMessageId) {
      db.botRequestOutcomes.recordBotAnswer(options.answerMessageId)
      db.inbox.markAsRead([options.answerMessageId], { kind: 'reply' })
    } else {
      settleActiveDelegatedHopMessage(db, claim.row.current_message_id)
    }
    return claim.row
  })
  if (!dq) {
    return false
  }

  const item = await store.get(dq.origin_item_uid)
  if (!isItemStillWaitingForDelegatedQuestion(item, dq)) {
    db.delegatedQuestions.cancelById(dq.id)
    return false
  }
  return applyEscalatedNeedsYouWrite(runtime, db, dq, item)
}

/** Completes an escalation that crashed between `claimEscalation` and `store.set` / `attachNeedsYouEvent`. */
export async function completeStrandedEscalatedNeedsYou(
  runtime: OrcaRuntimeService,
  dq: DelegatedQuestionRow
): Promise<boolean> {
  const db = runtime.parts.orchestration.getOrchestrationDb()
  const store = runtime.parts.bots.botItems.store()
  const item = await store.get(dq.origin_item_uid)
  if (
    item &&
    item.ownerBotId === dq.origin_bot_id &&
    item.assigneeKind !== 'owner' &&
    item.status === 'needs_you' &&
    item.questionEvent !== null
  ) {
    db.delegatedQuestions.attachNeedsYouEvent(dq.id, item.uid, item.questionEvent)
    return true
  }
  if (!isItemStillWaitingForDelegatedQuestion(item, dq)) {
    db.delegatedQuestions.cancelById(dq.id)
    return false
  }
  return applyEscalatedNeedsYouWrite(runtime, db, dq, item)
}
