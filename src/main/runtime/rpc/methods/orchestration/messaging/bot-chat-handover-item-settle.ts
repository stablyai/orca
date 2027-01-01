// Post-delivery item transfer settlement and observation-only replay recovery for uncertain
// DB-worker outcomes in one-way same-bot chat handovers.
import { errorMessage } from '#shared/errors/error-message'
import { isOrcaSessionId } from '#shared/agent-session/identity/orca-session-address'
import type {
  OrchestrationHandoverItemTransferFailure,
  OrchestrationHandoverItemTransferUncertain,
  OrchestrationHandoverReceipt,
  OrchestrationHandoverTransferredItem,
  OrchestrationSendResult
} from '#shared/orchestration/mailbox/orchestration-send-result'
import { BotItemError } from '../../../../../bots/items/bot-item-error'
import { createCanonicalOrcaSessionResolver } from '../../../../orchestration/addressing/session-lineage/canonical-orca-session-id'
import { readAgentSessionRecordStore } from '../../../../orchestration/addressing/session-lineage/structured-session-lineage'
import type { RpcContext } from '../../../core'
import {
  attachHandoverItemRecovery,
  readHandoverItemRecovery,
  stripMutationReplayNudge,
  type HandoverItemTransferRecovery
} from '../../../orchestration/mutations/orchestration-mutation-receipt'
import type { HandoverCheckpointItem } from './bot-chat-handover-checkpoint'
import { botChatHandoverReceiptNext } from './bot-chat-handover-format'
import {
  findCommittedHandoverTransferReadOnly,
  transferHandoverItemAfterDelivery,
  type HandoverItemTransferSource
} from './bot-chat-handover-target'

export type HandoverDeliveryState = 'accepted' | 'queued' | 'pending' | 'resumed_unknown'

type HandoverItemTransferOutcome = {
  transferredItem?: OrchestrationHandoverTransferredItem
  itemNotTransferred?: OrchestrationHandoverItemTransferFailure
  itemTransferUncertain?: OrchestrationHandoverItemTransferUncertain
}

function isDefiniteHandoverItemTransferFailure(error: unknown): error is BotItemError {
  return error instanceof BotItemError && error.code !== 'items_unavailable'
}

function toUncertainTransfer(
  item: HandoverCheckpointItem,
  error: unknown
): HandoverItemTransferOutcome {
  return {
    itemTransferUncertain: {
      number: item.number,
      uid: item.uid,
      code: error instanceof BotItemError ? error.code : 'item_transfer_uncertain',
      reason: errorMessage(error)
    }
  }
}

async function settleAcceptedHandoverItemTransfer(args: {
  context: RpcContext
  source: HandoverItemTransferSource
  item: HandoverCheckpointItem
  target: { chatId: string; sessionId: string; title: string | null }
  subject: string
  operationId: string
  retryOnUncertain: boolean
}): Promise<HandoverItemTransferOutcome> {
  const attempt = () =>
    transferHandoverItemAfterDelivery(
      args.context,
      args.source,
      args.item,
      args.target,
      args.subject,
      args.operationId
    )
  try {
    return { transferredItem: await attempt() }
  } catch (error) {
    if (isDefiniteHandoverItemTransferFailure(error)) {
      return {
        itemNotTransferred: {
          number: args.item.number,
          uid: args.item.uid,
          code: error.code,
          reason: errorMessage(error)
        }
      }
    }
    if (!args.retryOnUncertain) {
      return toUncertainTransfer(args.item, error)
    }
    try {
      return { transferredItem: await attempt() }
    } catch (retryError) {
      if (isDefiniteHandoverItemTransferFailure(retryError)) {
        return {
          itemNotTransferred: {
            number: args.item.number,
            uid: args.item.uid,
            code: retryError.code,
            reason: errorMessage(retryError)
          }
        }
      }
      return toUncertainTransfer(args.item, retryError)
    }
  }
}

function unconfirmedTurnItemGuidance(targetSessionId: string, itemNumber: number): string {
  return `Confirm this handover (matching its subject) ran in \`orca agent read ${targetSessionId}\` and check \`orca bot item show ${itemNumber}\` before reassigning separately; if you cannot verify acceptance, leave item ownership unchanged until the receiving chat or an authorized operator confirms receipt. Do not resend the handover.`
}

async function settleResumedUnknownHandoverItemTransfer(args: {
  context: RpcContext
  source: HandoverItemTransferSource
  item: HandoverCheckpointItem
  target: { chatId: string; sessionId: string; title: string | null }
  operationId: string
}): Promise<HandoverItemTransferOutcome> {
  try {
    const recovered = await findCommittedHandoverTransferReadOnly({
      context: args.context,
      source: args.source,
      validated: args.item,
      target: args.target,
      operationId: args.operationId
    })
    if (recovered) {
      return { transferredItem: recovered }
    }
    return {
      itemTransferUncertain: {
        number: args.item.number,
        uid: args.item.uid,
        code: 'delivery_acceptance_unknown',
        reason: `Turn acceptance could not be confirmed after resuming and no committed transfer for this handover was verified; check \`orca agent read ${args.target.sessionId}\` and \`orca bot item show ${args.item.number}\` before taking any action. Do not resend the handover or blindly reassign.`
      }
    }
  } catch (error) {
    return toUncertainTransfer(args.item, error)
  }
}

export async function settleHandoverItemTransfer(args: {
  context: RpcContext
  source: HandoverItemTransferSource
  item: HandoverCheckpointItem
  target: { chatId: string; sessionId: string; title: string | null }
  subject: string
  operationId: string
  deliveryState: HandoverDeliveryState
}): Promise<HandoverItemTransferOutcome> {
  if (args.deliveryState === 'queued') {
    return {
      itemNotTransferred: {
        number: args.item.number,
        uid: args.item.uid,
        code: 'delivery_queued',
        reason: `Handover turn is queued behind an active turn in the target chat and not yet accepted; item ownership is unchanged and will not transfer automatically when accepted. ${unconfirmedTurnItemGuidance(args.target.sessionId, args.item.number)}`
      }
    }
  }
  if (args.deliveryState === 'pending') {
    return {
      itemNotTransferred: {
        number: args.item.number,
        uid: args.item.uid,
        code: 'delivery_pending',
        reason: `Turn acceptance in the target chat is still pending; item ownership is unchanged and will not transfer automatically when accepted. ${unconfirmedTurnItemGuidance(args.target.sessionId, args.item.number)}`
      }
    }
  }
  if (args.deliveryState === 'resumed_unknown') {
    return settleResumedUnknownHandoverItemTransfer(args)
  }
  return settleAcceptedHandoverItemTransfer({ ...args, retryOnUncertain: true })
}

type StoredHandoverReceipt = {
  handover: OrchestrationHandoverReceipt
  next?: string
}

function parseItemTransferIssue(
  value: unknown
): OrchestrationHandoverItemTransferFailure | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return undefined
  }
  const obj: Record<string, unknown> = Object.fromEntries(Object.entries(value))
  return typeof obj.number === 'number' &&
    Number.isSafeInteger(obj.number) &&
    typeof obj.uid === 'string' &&
    typeof obj.code === 'string' &&
    typeof obj.reason === 'string'
    ? { number: obj.number, uid: obj.uid, code: obj.code, reason: obj.reason }
    : undefined
}

function parseStoredHandoverReceipt(value: unknown): StoredHandoverReceipt | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return null
  }
  const obj: Record<string, unknown> = Object.fromEntries(Object.entries(value))
  if (!obj.handover || typeof obj.handover !== 'object' || Array.isArray(obj.handover)) {
    return null
  }
  const h: Record<string, unknown> = Object.fromEntries(Object.entries(obj.handover))
  if (
    typeof h.delivered !== 'boolean' ||
    typeof h.botId !== 'string' ||
    typeof h.botName !== 'string' ||
    typeof h.fromChatId !== 'string' ||
    typeof h.targetChatId !== 'string' ||
    typeof h.targetSessionId !== 'string' ||
    typeof h.clientMessageId !== 'string'
  ) {
    return null
  }
  const itemNotTransferred = parseItemTransferIssue(h.itemNotTransferred)
  const itemTransferUncertain = parseItemTransferIssue(h.itemTransferUncertain)
  const handover: OrchestrationHandoverReceipt = {
    delivered: h.delivered,
    botId: h.botId,
    botName: h.botName,
    fromChatId: h.fromChatId,
    targetChatId: h.targetChatId,
    targetSessionId: h.targetSessionId,
    ...(typeof h.targetChatTitle === 'string' || h.targetChatTitle === null
      ? { targetChatTitle: h.targetChatTitle }
      : {}),
    clientMessageId: h.clientMessageId,
    ...(h.queued === true ? { queued: true as const } : {}),
    ...(h.pending === true ? { pending: true as const } : {}),
    ...(h.createdChat === true ? { createdChat: true as const } : {}),
    ...(itemNotTransferred ? { itemNotTransferred } : {}),
    ...(itemTransferUncertain ? { itemTransferUncertain } : {})
  }
  return {
    handover,
    ...(typeof obj.next === 'string' ? { next: obj.next } : {})
  }
}

function withRecoveryIfDurable(
  context: RpcContext,
  receipt: OrchestrationSendResult,
  recovery: HandoverItemTransferRecovery
): OrchestrationSendResult {
  return context.orchestrationMutation ? attachHandoverItemRecovery(receipt, recovery) : receipt
}

/** Observation-only replay for an already-delivered handover whose post-delivery item transfer was
 *  uncertain (`items_unavailable`). Never sends another turn; only settles item ownership via the
 *  original operation ID and upgrades the completed durable receipt when settled. */
export async function recoverUncertainHandoverItemOnReplay(
  context: RpcContext,
  replayedReceipt: unknown
): Promise<OrchestrationSendResult> {
  const recovery = readHandoverItemRecovery(replayedReceipt)
  const stripped = stripMutationReplayNudge(replayedReceipt)
  const parsed = parseStoredHandoverReceipt(stripped)
  if (!recovery || !parsed) {
    return parsed ?? { duplicate: true }
  }
  const bot = context.runtime.parts.bots.records.list().find((entry) => entry.id === recovery.botId)
  if (!bot) {
    return withRecoveryIfDurable(context, parsed, recovery)
  }
  await context.runtime.parts.chatHost.ensureStructuredAgentSessionHost().catch(() => undefined)
  const sessionStore = readAgentSessionRecordStore()
  const resolveRoot = sessionStore ? createCanonicalOrcaSessionResolver(sessionStore) : null
  const source: HandoverItemTransferSource = {
    bot,
    chatId: recovery.sourceChatId,
    chatTitle: recovery.sourceChatTitle,
    actor: { kind: 'bot', botId: bot.id, chatId: recovery.sourceChatId },
    rootOf: (id) => (resolveRoot && isOrcaSessionId(id) ? resolveRoot(id) : id)
  }
  const outcome = await settleAcceptedHandoverItemTransfer({
    context,
    source,
    item: recovery.item,
    target: {
      chatId: recovery.targetChatId,
      sessionId: recovery.targetSessionId,
      title: recovery.targetChatTitle
    },
    subject: recovery.subject,
    operationId: recovery.operationId,
    retryOnUncertain: false
  })
  const {
    itemNotTransferred: _oldNotTransferred,
    itemTransferUncertain: _oldUncertain,
    transferredItem: _oldTransferred,
    ...baseHandover
  } = parsed.handover
  const handover: OrchestrationHandoverReceipt = {
    ...baseHandover,
    ...(outcome.transferredItem ? { transferredItem: outcome.transferredItem } : {}),
    ...(outcome.itemNotTransferred ? { itemNotTransferred: outcome.itemNotTransferred } : {}),
    ...(outcome.itemTransferUncertain
      ? { itemTransferUncertain: outcome.itemTransferUncertain }
      : {})
  }
  const updated: OrchestrationSendResult = {
    handover,
    next: botChatHandoverReceiptNext({
      targetChatId: recovery.targetChatId,
      targetSessionId: recovery.targetSessionId,
      targetChatTitle: recovery.targetChatTitle,
      queued: false,
      transferredItemNumber: outcome.transferredItem?.number,
      itemNotTransferred: outcome.itemNotTransferred,
      itemTransferUncertain: outcome.itemTransferUncertain
    })
  }
  return outcome.itemTransferUncertain ? withRecoveryIfDurable(context, updated, recovery) : updated
}
