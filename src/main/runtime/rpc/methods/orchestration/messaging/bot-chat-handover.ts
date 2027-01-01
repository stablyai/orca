// First-class one-way handover between sibling chats of one bot: delivers a real visible turn into
// the target chat with no reply loop and optionally transfers open item ownership.
import type { z } from 'zod'
import { isOrcaSessionId } from '#shared/agent-session/identity/orca-session-address'
import { soleTeammateOfActsFor } from '#shared/bots/access/bot-acts-for'
import { botHomeActsFor } from '#shared/bots/chats/bot-home-of'
import { isBotGroupMemberSession } from '#shared/bots/groups/bot-group'
import { errorMessage } from '#shared/errors/error-message'
import type {
  OrchestrationHandoverReceipt,
  OrchestrationSendResult
} from '#shared/orchestration/mailbox/orchestration-send-result'
import { isBotBackgroundRun } from '../../../../../bots/automations/bot-background-run-records'
import { botHomeOfChat } from '../../../../../bots/access/bot-conversation-acts-for'
import { turnActsForOwner } from '../../../../../bots/access/bot-request-asker'
import { requestAskersOf } from '../../../../../bots/access/bot-request-askers-of'
import {
  closeBotSession,
  requireStructuredHost,
  runtimeBotChats,
  startBotSession
} from '../../../../../bots/chats/bot-chat-session'
import { isBotOwnChat } from '../../../../../bots/chats/bot-own-chat'
import { showBotSessionTab } from '../../../../../bots/chats/bot-session-tab-show'
import { botOfSession } from '../../../../../bots/chats/bot-session-tabs'
import { teammateTabListKey } from '../../../../../bots/team-share/teammate-rules'
import { sessionCallerOf } from '../../../../orchestration/addressing/orchestration-caller-identity'
import { createCanonicalOrcaSessionResolver } from '../../../../orchestration/addressing/session-lineage/canonical-orca-session-id'
import { readAgentSessionRecordStore } from '../../../../orchestration/addressing/session-lineage/structured-session-lineage'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'
import type { RpcContext } from '../../../core'
import { attachHandoverItemRecovery } from '../../../orchestration/mutations/orchestration-mutation-receipt'
import {
  forgetHandoverOperationId,
  HANDOVER_OUTCOME_UNKNOWN_REFUSALS,
  readHandoverMutationCheckpoint,
  resolveHandoverOperationId,
  type HandoverCheckpointItem,
  type HandoverMutationCheckpoint
} from './bot-chat-handover-checkpoint'
import {
  botChatHandoverReceiptNext,
  botChatHandoverSenderSource,
  formatBotChatHandoverMessage
} from './bot-chat-handover-format'
import {
  recoverUncertainHandoverItemOnReplay,
  settleHandoverItemTransfer,
  type HandoverDeliveryState
} from './bot-chat-handover-item-settle'
import {
  HANDOVER_NOTHING_SENT,
  resolveHandoverTarget,
  validateHandoverItem,
  type AuthorizedHandoverSource,
  type PlannedHandoverTarget
} from './bot-chat-handover-target'
import { readActingSender } from './bot-recipient'
import type { SendParams } from './send-params'

type HandoverParams = z.infer<typeof SendParams>

type ResolvedHandoverTarget = {
  chatId: string
  sessionId: string
  title: string | null
  createdChat: boolean
}

async function authorizeHandoverSource(context: RpcContext): Promise<AuthorizedHandoverSource> {
  const { runtime } = context
  if (!runtime.parts.bots.records.enabled()) {
    throw new OrchestrationError(
      'bots_disabled',
      'Bots are off on this computer, so nothing was handed over.',
      HANDOVER_NOTHING_SENT
    )
  }
  if (context.pairedDeviceId !== undefined || context.orchestrationCaller?.kind === 'peer') {
    throw new OrchestrationError(
      'forbidden',
      'One-way chat handovers only run from a local chat of the same bot. Nothing was sent.',
      HANDOVER_NOTHING_SENT
    )
  }
  const caller = sessionCallerOf(context.orchestrationCaller)
  const callerSessionId = caller?.sessionId
  if (!caller || !callerSessionId) {
    throw new OrchestrationError(
      'forbidden',
      'One-way chat handovers can only be sent from a bot chat on this computer. Nothing was sent.',
      HANDOVER_NOTHING_SENT
    )
  }
  if (isBotGroupMemberSession(callerSessionId)) {
    throw new OrchestrationError(
      'invalid_argument',
      'Group room chats cannot perform one-way same-bot handovers. Nothing was sent.',
      HANDOVER_NOTHING_SENT
    )
  }
  await runtime.parts.chatHost.ensureStructuredAgentSessionHost().catch(() => undefined)
  const db = runtime.parts.orchestration.getOrchestrationDb()
  const acting = await readActingSender(runtime, db, callerSessionId, { sender: caller }, null)
  if (acting?.worker || acting?.dispatchId) {
    throw new OrchestrationError(
      'bot_request_worker',
      "Handing a topic over between chats is the call of the bot's own chat, not a worker. Nothing was sent.",
      HANDOVER_NOTHING_SENT
    )
  }
  const store = readAgentSessionRecordStore()
  const sourceRecord = store?.getRecord(callerSessionId) ?? null
  const background =
    runtime.parts.bots.lookAround.botOfLook(callerSessionId) !== null ||
    runtime.parts.bots.lookAround.botOfTidyUp(callerSessionId) !== null ||
    (sourceRecord !== null && isBotBackgroundRun(runtime.parts.bots.lookAround, sourceRecord))
  const bot = acting?.bot ?? botOfSession(runtime.parts.bots.records, callerSessionId)
  if (
    !acting ||
    !bot ||
    bot.deleting ||
    background ||
    !store ||
    !sourceRecord ||
    !isBotOwnChat(sourceRecord, db, store)
  ) {
    throw new OrchestrationError(
      'forbidden',
      'One-way chat handovers can only be sent from one of a bot’s own chats. Nothing was sent.',
      HANDOVER_NOTHING_SENT
    )
  }
  if (bot.paused) {
    throw new OrchestrationError(
      'bot_paused',
      `${bot.name} is paused, so nothing was handed over until its owner unpauses it.`,
      HANDOVER_NOTHING_SENT
    )
  }
  const resolveRoot = createCanonicalOrcaSessionResolver(store)
  const rootOf = (id: string) => (isOrcaSessionId(id) ? resolveRoot(id) : id)
  const chatId = rootOf(callerSessionId)
  const homeOf = botHomeOfChat(runtime, bot, chatId)
  const authorized =
    homeOf === 'owner'
      ? turnActsForOwner(acting.turn)
      : soleTeammateOfActsFor(requestAskersOf(acting.turn)) === homeOf.accountId &&
        acting.turn.typedByUnnamed !== true
  if (!authorized) {
    throw new OrchestrationError(
      'forbidden',
      "A one-way handover into another chat of this bot requires a turn acting for that chat's person. Use --type handoff or --type question instead. Nothing was sent.",
      HANDOVER_NOTHING_SENT
    )
  }
  return {
    bot,
    sessionId: callerSessionId,
    chatId,
    chatTitle: sourceRecord.conversationName ?? null,
    homeOf,
    actor: { kind: 'bot', botId: bot.id, chatId },
    rootOf
  }
}

async function createSiblingHandoverChat(
  context: RpcContext,
  source: AuthorizedHandoverSource,
  title: string
): Promise<string> {
  const { runtime } = context
  const sessionId = await startBotSession(runtime, source.bot, {
    background: true,
    actsFor: {
      actsFor: botHomeActsFor(source.bot, source.homeOf),
      ...(source.homeOf !== 'owner'
        ? { listHolder: teammateTabListKey({ botId: source.bot.id, ...source.homeOf }) }
        : {})
    }
  })
  await (
    await requireStructuredHost(runtime)
  ).mutations
    .setUserConversationName(sessionId, title, 'rename')
    .catch((error: unknown) => console.warn('[bots] could not name handover chat', error))
  return sessionId
}

async function materializeHandoverTarget(
  context: RpcContext,
  source: AuthorizedHandoverSource,
  planned: PlannedHandoverTarget
): Promise<ResolvedHandoverTarget> {
  if (planned.kind === 'new') {
    const sessionId = await createSiblingHandoverChat(context, source, planned.title)
    return { chatId: source.rootOf(sessionId), sessionId, title: planned.title, createdChat: true }
  }
  if (planned.kind === 'home-deferred') {
    const sessionId = await runtimeBotChats(context.runtime).ensure(source.bot.id, source.homeOf)
    const chatId = source.rootOf(sessionId)
    if (chatId === source.chatId) {
      throw new OrchestrationError(
        'bot_self',
        'You are already in that chat; nothing was handed over. Pick another of your chats with --chat <id> (`orca bot chats` lists them) or --chat new.',
        HANDOVER_NOTHING_SENT
      )
    }
    const homeRecord = readAgentSessionRecordStore()?.getRecord(sessionId)
    return { chatId, sessionId, title: homeRecord?.conversationName ?? null, createdChat: false }
  }
  return { ...planned, createdChat: false }
}

async function deliverHandoverTurn(
  context: RpcContext,
  source: AuthorizedHandoverSource,
  target: ResolvedHandoverTarget,
  text: string,
  operationId: string,
  cacheKey: string | undefined,
  resumed: boolean
) {
  const senderSource = botChatHandoverSenderSource({
    sourceSessionId: source.sessionId,
    sourceChatTitle: source.chatTitle,
    botName: source.bot.name,
    agent: source.bot.agent
  })
  const cleanupDefiniteFailure = async () => {
    forgetHandoverOperationId(cacheKey)
    if (!resumed && target.createdChat) {
      await closeBotSession(context.runtime, target.sessionId, 'bot-handover-failed').catch(
        (error: unknown) => console.warn('[bots] could not close failed handover chat', error)
      )
    }
  }
  context.markMutationEffectPossible?.()
  let delivered: Awaited<ReturnType<ReturnType<typeof runtimeBotChats>['sendToSession']>>
  try {
    delivered = await runtimeBotChats(context.runtime).sendToSession(
      source.bot.id,
      target.sessionId,
      text,
      { messageId: operationId },
      senderSource
    )
  } catch (error) {
    if (error instanceof OrchestrationError) {
      throw error
    }
    // Transport or host errors may occur after admission: keep the checkpointed chat and operation ID.
    throw new OrchestrationError(
      'delivery_failed',
      `Could not confirm handover delivery to target chat ${target.chatId}: ${errorMessage(error)}`
    )
  }
  const { outcome } = delivered
  if (outcome.kind === 'refused') {
    if (HANDOVER_OUTCOME_UNKNOWN_REFUSALS.has(outcome.refusal.code)) {
      throw new OrchestrationError(
        'operation_unknown',
        `Handover to target chat ${target.chatId} may already have been admitted (${outcome.refusal.message}). Retry with the same request ID.`,
        context.orchestrationMutation ? { requestId: context.orchestrationMutation.requestId } : {}
      )
    }
    await cleanupDefiniteFailure()
    throw new OrchestrationError(
      'delivery_failed',
      `Target chat ${target.chatId} refused the handover: ${outcome.refusal.message}`,
      HANDOVER_NOTHING_SENT
    )
  }
  if (outcome.kind === 'sent' && outcome.submission?.dispatchState === 'rejected') {
    await cleanupDefiniteFailure()
    throw new OrchestrationError(
      'delivery_failed',
      outcome.submission.reason ?? `Target chat ${target.chatId} did not accept the handover.`,
      HANDOVER_NOTHING_SENT
    )
  }
  return { sessionId: delivered.sessionId, outcome }
}

async function prepareHandoverAttempt(
  context: RpcContext,
  source: AuthorizedHandoverSource,
  params: HandoverParams
): Promise<{
  target: ResolvedHandoverTarget
  text: string
  operationId: string
  cacheKey?: string
  item?: HandoverCheckpointItem
}> {
  if (context.pendingMutationCheckpoint !== undefined) {
    const resumed = readHandoverMutationCheckpoint(context.pendingMutationCheckpoint, source.bot.id)
    if (!resumed) {
      throw new OrchestrationError(
        'operation_unknown',
        'A previous handover attempt may already have been admitted and its checkpoint could not be read. Inspect the target chat before retrying.',
        context.orchestrationMutation ? { requestId: context.orchestrationMutation.requestId } : {}
      )
    }
    return {
      target: {
        chatId: resumed.targetChatId,
        sessionId: resumed.targetSessionId,
        title: resumed.targetChatTitle,
        createdChat: resumed.createdChat
      },
      text: resumed.text,
      operationId: resumed.operationId,
      item: resumed.item
    }
  }
  const planned = await resolveHandoverTarget(context, source, params)
  const validatedItem = await validateHandoverItem(context, source, params.item)
  const target = await materializeHandoverTarget(context, source, planned)
  const text = formatBotChatHandoverMessage({
    sourceChatId: source.chatId,
    sourceChatTitle: source.chatTitle,
    subject: params.subject,
    body: params.body,
    priority: params.priority,
    requestedItem: validatedItem?.summary
  })
  const { operationId, cacheKey } = resolveHandoverOperationId(context)
  const item: HandoverCheckpointItem | undefined = validatedItem
    ? {
        uid: validatedItem.record.uid,
        number: validatedItem.record.number,
        title: validatedItem.record.title,
        chatId: validatedItem.record.chatId
      }
    : undefined
  const checkpoint: HandoverMutationCheckpoint = {
    v: 1,
    kind: 'bot-chat-handover',
    botId: source.bot.id,
    operationId,
    targetChatId: target.chatId,
    targetSessionId: target.sessionId,
    targetChatTitle: target.title,
    createdChat: target.createdChat,
    text,
    ...(item ? { item } : {})
  }
  context.checkpointMutationReceipt?.(checkpoint)
  return { target, text, operationId, cacheKey, item }
}

function classifyHandoverDelivery(
  outcome: Awaited<ReturnType<typeof deliverHandoverTurn>>['outcome'],
  resumed: boolean
): { queued: boolean; pending: boolean; deliveryState: HandoverDeliveryState } {
  const queued = outcome.kind === 'queued'
  const dispatchState = outcome.kind === 'sent' ? outcome.submission?.dispatchState : undefined
  const pending = outcome.kind === 'sent' && dispatchState !== 'accepted'
  const acceptanceUnknown =
    outcome.kind === 'sent' && dispatchState !== 'accepted' && dispatchState !== 'pending'
  const deliveryState: HandoverDeliveryState = queued
    ? 'queued'
    : resumed && acceptanceUnknown
      ? 'resumed_unknown'
      : pending
        ? 'pending'
        : 'accepted'
  return { queued, pending, deliveryState }
}

export async function deliverBotChatHandover(
  context: RpcContext,
  params: HandoverParams
): Promise<OrchestrationSendResult> {
  if (context.replayedMutationReceipt !== undefined) {
    return recoverUncertainHandoverItemOnReplay(context, context.replayedMutationReceipt)
  }
  const source = await authorizeHandoverSource(context)
  const resumed = context.pendingMutationCheckpoint !== undefined
  const attempt = await prepareHandoverAttempt(context, source, params)
  const { target, text, operationId, cacheKey, item } = attempt
  const delivered = await deliverHandoverTurn(
    context,
    source,
    target,
    text,
    operationId,
    cacheKey,
    resumed
  )
  if (target.createdChat) {
    await showBotSessionTab(context.runtime.parts.chats, source.bot, target.sessionId).catch(
      (error: unknown) => console.warn('[bots] could not show new handover chat tab', error)
    )
  }
  const { queued, pending, deliveryState } = classifyHandoverDelivery(delivered.outcome, resumed)
  const itemOutcome = item
    ? await settleHandoverItemTransfer({
        context,
        source,
        item,
        target: { chatId: target.chatId, sessionId: delivered.sessionId, title: target.title },
        subject: params.subject,
        operationId,
        deliveryState
      })
    : {}
  const effectiveDelivered = deliveryState === 'accepted' || Boolean(itemOutcome.transferredItem)
  const effectivePending = pending && !itemOutcome.transferredItem
  const handover: OrchestrationHandoverReceipt = {
    delivered: effectiveDelivered,
    botId: source.bot.id,
    botName: source.bot.name,
    fromChatId: source.chatId,
    targetChatId: target.chatId,
    targetSessionId: delivered.sessionId,
    targetChatTitle: target.title,
    clientMessageId: delivered.outcome.clientMessageId,
    ...(queued ? { queued: true as const } : {}),
    ...(effectivePending ? { pending: true as const } : {}),
    ...(target.createdChat ? { createdChat: true as const } : {}),
    ...(itemOutcome.transferredItem ? { transferredItem: itemOutcome.transferredItem } : {}),
    ...(itemOutcome.itemNotTransferred
      ? { itemNotTransferred: itemOutcome.itemNotTransferred }
      : {}),
    ...(itemOutcome.itemTransferUncertain
      ? { itemTransferUncertain: itemOutcome.itemTransferUncertain }
      : {})
  }
  const baseReceipt: OrchestrationSendResult = {
    handover,
    next: botChatHandoverReceiptNext({
      targetChatId: target.chatId,
      targetSessionId: delivered.sessionId,
      targetChatTitle: target.title,
      queued,
      pending: effectivePending,
      transferredItemNumber: itemOutcome.transferredItem?.number,
      itemNotTransferred: itemOutcome.itemNotTransferred,
      itemTransferUncertain: itemOutcome.itemTransferUncertain
    })
  }
  const receipt =
    deliveryState === 'accepted' &&
    item &&
    itemOutcome.itemTransferUncertain &&
    context.orchestrationMutation
      ? attachHandoverItemRecovery(baseReceipt, {
          operationId,
          botId: source.bot.id,
          sourceChatId: source.chatId,
          sourceChatTitle: source.chatTitle,
          targetChatId: target.chatId,
          targetSessionId: delivered.sessionId,
          targetChatTitle: target.title,
          subject: params.subject,
          item
        })
      : baseReceipt
  context.recordMutationReceipt?.(receipt)
  forgetHandoverOperationId(cacheKey)
  return receipt
}
