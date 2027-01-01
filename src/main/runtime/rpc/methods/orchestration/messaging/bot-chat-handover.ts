// First-class one-way handover between sibling chats of one bot: delivers a real visible turn into
// the target chat with no reply loop and optionally transfers open item ownership.
import type { z } from 'zod'
import { isOrcaSessionId } from '#shared/agent-session/identity/orca-session-address'
import {
  AGENT_SESSION_MAX_NEW_OPERATION_AGE_MS,
  parseAgentSessionOperationTimestamp
} from '#shared/agent-session/lifecycle/operations/agent-session-host-authority'
import { canonicalAgentSessionDigest } from '#shared/agent-session/lifecycle/operations/agent-session-mutation-envelope'
import { soleTeammateOfActsFor } from '#shared/bots/access/bot-acts-for'
import { botHomeActsFor } from '#shared/bots/chats/bot-home-of'
import { isBotGroupMemberSession } from '#shared/bots/groups/bot-group'
import { errorMessage } from '#shared/errors/error-message'
import type {
  OrchestrationHandoverItemTransferFailure,
  OrchestrationHandoverReceipt,
  OrchestrationHandoverTransferredItem,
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
import { BotItemError } from '../../../../../bots/items/bot-item-error'
import { teammateTabListKey } from '../../../../../bots/team-share/teammate-rules'
import { sessionCallerOf } from '../../../../orchestration/addressing/orchestration-caller-identity'
import { createCanonicalOrcaSessionResolver } from '../../../../orchestration/addressing/session-lineage/canonical-orca-session-id'
import { readAgentSessionRecordStore } from '../../../../orchestration/addressing/session-lineage/structured-session-lineage'
import { mintAgentSessionOperationId } from '../../../../orchestration/mailbox/structured-pointer/structured-pointer-operation-id'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'
import type { RpcContext } from '../../../core'
import {
  botChatHandoverReceiptNext,
  botChatHandoverSenderSource,
  formatBotChatHandoverMessage
} from './bot-chat-handover-format'
import {
  HANDOVER_NOTHING_SENT,
  resolveHandoverTarget,
  transferHandoverItemAfterDelivery,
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

const MAX_CACHED_HANDOVER_OPERATION_IDS = 256
const handoverOperationIds = new Map<string, string>()

function cacheHandoverOperationId(key: string, operationId: string): void {
  if (handoverOperationIds.size >= MAX_CACHED_HANDOVER_OPERATION_IDS) {
    const oldest = handoverOperationIds.keys().next().value
    if (oldest !== undefined) {
      handoverOperationIds.delete(oldest)
    }
  }
  handoverOperationIds.set(key, operationId)
}

function readCheckpointedHandoverOperationId(receipt: string | null | undefined): string | null {
  if (!receipt) {
    return null
  }
  try {
    const parsed: unknown = JSON.parse(receipt)
    if (
      parsed &&
      typeof parsed === 'object' &&
      'handoverOperationId' in parsed &&
      typeof parsed.handoverOperationId === 'string' &&
      parseAgentSessionOperationTimestamp(parsed.handoverOperationId) !== null
    ) {
      return parsed.handoverOperationId
    }
  } catch {
    return null
  }
  return null
}

function parseSqliteUtcTimestampMs(raw: string | undefined): number | null {
  if (!raw) {
    return null
  }
  const iso = raw.includes('T') ? raw : `${raw.replace(' ', 'T')}Z`
  const ms = Date.parse(iso)
  return Number.isSafeInteger(ms) && ms >= 1_000_000_000_000 ? ms : null
}

/** Mints a valid host-shaped `<13-digit-ms>-<32-hex>` operation ID once per handover mutation key
 *  so real structured-session admission accepts it and retries reuse the exact same ID. */
function resolveHandoverOperationId(context: RpcContext): {
  operationId: string
  cacheKey?: string
} {
  const mutation = context.orchestrationMutation
  if (!mutation) {
    return { operationId: mintAgentSessionOperationId(Date.now()) }
  }
  const cacheKey = `${mutation.callerFingerprint}:${mutation.requestId}`
  const cached = handoverOperationIds.get(cacheKey)
  if (cached) {
    return { operationId: cached, cacheKey }
  }
  const row = context.runtime.parts.orchestration
    .getOrchestrationDb()
    .mutationReceipts.getMutationReceipt(mutation.callerFingerprint, mutation.requestId)
  const checkpointed = readCheckpointedHandoverOperationId(row?.receipt)
  if (checkpointed) {
    cacheHandoverOperationId(cacheKey, checkpointed)
    return { operationId: checkpointed, cacheKey }
  }
  const now = Date.now()
  const rowMs = parseSqliteUtcTimestampMs(row?.created_at)
  const timestamp =
    rowMs !== null && Math.abs(now - rowMs) < AGENT_SESSION_MAX_NEW_OPERATION_AGE_MS / 2
      ? rowMs
      : now
  const entropy = canonicalAgentSessionDigest({
    domain: 'orchestration:bot-chat-handover',
    callerFingerprint: mutation.callerFingerprint,
    requestId: mutation.requestId
  }).slice(0, 32)
  const operationId = `${String(timestamp).padStart(13, '0')}-${entropy}`
  cacheHandoverOperationId(cacheKey, operationId)
  return { operationId, cacheKey }
}

async function deliverHandoverTurn(
  context: RpcContext,
  source: AuthorizedHandoverSource,
  target: ResolvedHandoverTarget,
  text: string,
  operationId: string
) {
  const senderSource = botChatHandoverSenderSource({
    sourceSessionId: source.sessionId,
    sourceChatTitle: source.chatTitle,
    botName: source.bot.name,
    agent: source.bot.agent
  })
  const cleanupNewChat = async () => {
    if (target.createdChat) {
      await closeBotSession(context.runtime, target.sessionId, 'bot-handover-failed').catch(
        (error: unknown) => console.warn('[bots] could not close failed handover chat', error)
      )
    }
  }
  context.checkpointMutationReceipt?.({ handoverOperationId: operationId })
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
    await cleanupNewChat()
    if (error instanceof OrchestrationError) {
      throw error
    }
    throw new OrchestrationError(
      'delivery_failed',
      `Could not deliver handover to target chat ${target.chatId}: ${errorMessage(error)}`,
      HANDOVER_NOTHING_SENT
    )
  }
  const { outcome } = delivered
  if (outcome.kind === 'refused') {
    await cleanupNewChat()
    throw new OrchestrationError(
      'delivery_failed',
      `Target chat ${target.chatId} refused the handover: ${outcome.refusal.message}`,
      HANDOVER_NOTHING_SENT
    )
  }
  if (outcome.kind === 'sent' && outcome.submission?.dispatchState === 'rejected') {
    await cleanupNewChat()
    throw new OrchestrationError(
      'delivery_failed',
      outcome.submission.reason ?? `Target chat ${target.chatId} did not accept the handover.`,
      HANDOVER_NOTHING_SENT
    )
  }
  return { sessionId: delivered.sessionId, outcome }
}

async function settleHandoverItemTransfer(
  context: RpcContext,
  source: AuthorizedHandoverSource,
  validatedItem: NonNullable<Awaited<ReturnType<typeof validateHandoverItem>>>,
  target: ResolvedHandoverTarget,
  subject: string,
  pending: boolean
): Promise<{
  transferredItem?: OrchestrationHandoverTransferredItem
  itemNotTransferred?: OrchestrationHandoverItemTransferFailure
}> {
  if (pending) {
    return {
      itemNotTransferred: {
        number: validatedItem.record.number,
        uid: validatedItem.record.uid,
        code: 'delivery_pending',
        reason:
          'Turn acceptance in the target chat is still pending, so item ownership remained on the sending chat.'
      }
    }
  }
  try {
    const transferredItem = await transferHandoverItemAfterDelivery(
      context,
      source,
      validatedItem,
      target,
      subject
    )
    return { transferredItem }
  } catch (error) {
    return {
      itemNotTransferred: {
        number: validatedItem.record.number,
        uid: validatedItem.record.uid,
        code: error instanceof BotItemError ? error.code : 'item_transfer_failed',
        reason: errorMessage(error)
      }
    }
  }
}

export async function deliverBotChatHandover(
  context: RpcContext,
  params: HandoverParams
): Promise<OrchestrationSendResult> {
  const source = await authorizeHandoverSource(context)
  const planned = await resolveHandoverTarget(context, source, params)
  const validatedItem = await validateHandoverItem(context, source, params.item)
  const target = await materializeHandoverTarget(context, source, planned)
  const text = formatBotChatHandoverMessage({
    sourceChatId: source.chatId,
    sourceChatTitle: source.chatTitle,
    subject: params.subject,
    body: params.body,
    priority: params.priority,
    transferredItem: validatedItem?.summary
  })
  const { operationId, cacheKey } = resolveHandoverOperationId(context)
  const delivered = await deliverHandoverTurn(context, source, target, text, operationId)
  if (target.createdChat) {
    await showBotSessionTab(context.runtime.parts.chats, source.bot, target.sessionId).catch(
      (error: unknown) => console.warn('[bots] could not show new handover chat tab', error)
    )
  }
  const queued = delivered.outcome.kind === 'queued'
  const pending =
    delivered.outcome.kind === 'sent' && delivered.outcome.submission?.dispatchState !== 'accepted'
  const itemOutcome = validatedItem
    ? await settleHandoverItemTransfer(
        context,
        source,
        validatedItem,
        target,
        params.subject,
        pending
      )
    : {}
  const handover: OrchestrationHandoverReceipt = {
    delivered: !pending,
    botId: source.bot.id,
    botName: source.bot.name,
    fromChatId: source.chatId,
    targetChatId: target.chatId,
    targetSessionId: delivered.sessionId,
    targetChatTitle: target.title,
    clientMessageId: delivered.outcome.clientMessageId,
    ...(queued ? { queued: true as const } : {}),
    ...(pending ? { pending: true as const } : {}),
    ...(target.createdChat ? { createdChat: true as const } : {}),
    ...(itemOutcome.transferredItem ? { transferredItem: itemOutcome.transferredItem } : {}),
    ...(itemOutcome.itemNotTransferred
      ? { itemNotTransferred: itemOutcome.itemNotTransferred }
      : {})
  }
  const receipt: OrchestrationSendResult = {
    handover,
    next: botChatHandoverReceiptNext({
      targetChatId: target.chatId,
      targetChatTitle: target.title,
      queued,
      pending,
      transferredItemNumber: itemOutcome.transferredItem?.number,
      itemNotTransferred: itemOutcome.itemNotTransferred
    })
  }
  context.recordMutationReceipt?.(receipt)
  if (cacheKey) {
    handoverOperationIds.delete(cacheKey)
  }
  return receipt
}
