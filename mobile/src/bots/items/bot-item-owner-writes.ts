import * as z from 'zod'
import { BotItemSchema } from '../../../../src/shared/bots/bot-item-schema'
import { BOT_ITEM_LIMITS, type BotItem } from '../../../../src/shared/bots/bot-items'
import { isRpcDeliveryUnknown } from '../../transport/rpc/rpc-delivery-ambiguity'
import { RpcRefusedError } from '../../transport/rpc/rpc-refused-error'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { bindDeferredRpcOperation, defineRpcOperation } from '../../transport/rpc/rpc-operation'
import { rpcResultVariant } from '../../transport/rpc/rpc-operation-result-reader'
import { botFailureMessage } from '../bot-failure-message'
import { setBotItemsStatus, type BotItemWriteOutcome } from './bot-item-operations'

const BotItemOwnerWriteReplySchema = z.object({
  item: z.unknown().pipe(BotItemSchema),
  eventId: z.string().nullable().optional(),
  woke: z.boolean().optional()
})

const itemOwnerAdd = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'bots.items.owner.add',
    method: 'bots.items.owner.add',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('bot-item-added', BotItemOwnerWriteReplySchema)
  })
)

const itemOwnerEdit = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'bots.items.owner.edit',
    method: 'bots.items.owner.edit',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('bot-item-edited', BotItemOwnerWriteReplySchema)
  })
)

const itemOwnerReassign = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'bots.items.owner.reassign',
    method: 'bots.items.owner.reassign',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('bot-item-reassigned', z.unknown())
  })
)

type OwnerWriteOutcome<Result> =
  | { kind: 'done'; result: Result }
  | Exclude<BotItemWriteOutcome, { kind: 'done' }>

async function write<Result>(
  send: () => Promise<Result | Error>
): Promise<OwnerWriteOutcome<Result>> {
  let reply: Result | Error
  try {
    reply = await send()
  } catch (error) {
    return isRpcDeliveryUnknown(error) ? { kind: 'unknown' } : { kind: 'not-sent' }
  }
  return reply instanceof Error
    ? {
        kind: 'refused',
        message: botFailureMessage(reply) ?? reply.message,
        ...(reply instanceof RpcRefusedError ? { code: reply.code } : {})
      }
    : { kind: 'done', result: reply }
}

export type OwnerAddBotItemResult = {
  item: BotItem
  eventId: string | null
  woke: boolean
}

export type OwnerAddBotItemOutcome =
  | { kind: 'done'; value: OwnerAddBotItemResult }
  | { kind: 'refused'; message: string; code?: string }
  | { kind: 'unknown' }
  | { kind: 'not-sent' }

/** Creates a bot item directly as the owner; `startImmediately` wakes the bot's Home Chat right away. */
export async function addOwnerBotItem(
  client: RpcClient,
  params: {
    botId: string
    title: string
    description?: string
    doneMeans?: string
    status?: 'planned' | 'working'
    startImmediately?: boolean
    chatId?: string
    requestId?: string
  }
): Promise<OwnerAddBotItemOutcome> {
  const outcome = await write<OwnerAddBotItemResult>(async () => {
    const reply = await itemOwnerAdd.request(
      client,
      {
        botId: params.botId,
        title: params.title,
        ...(params.description !== undefined ? { description: params.description } : {}),
        ...(params.doneMeans !== undefined ? { doneMeans: params.doneMeans } : {}),
        ...(params.status !== undefined ? { status: params.status } : {}),
        ...(params.startImmediately !== undefined
          ? { startImmediately: params.startImmediately }
          : {}),
        ...(params.chatId ? { chatId: params.chatId } : {}),
        ...(params.requestId ? { requestId: params.requestId } : {})
      },
      { failWhenDisconnected: true }
    )
    try {
      const parsed = itemOwnerAdd.interpret(reply)
      return {
        item: parsed.item,
        eventId: parsed.eventId ?? null,
        woke: parsed.woke ?? false
      } satisfies OwnerAddBotItemResult
    } catch (error) {
      return error instanceof Error ? error : new Error(String(error))
    }
  })
  if (outcome.kind === 'done') {
    return { kind: 'done', value: outcome.result }
  }
  return outcome
}

/** Edits an existing bot item's title, description, or doneMeans on its owning host. */
export function editOwnerBotItem(
  client: RpcClient,
  params: {
    botId?: string
    item: string
    expectedVersion?: number
    title?: string
    description?: string
    doneMeans?: string
  }
): Promise<BotItemWriteOutcome> {
  return write(async () => {
    const reply = await itemOwnerEdit.request(
      client,
      {
        ...(params.botId ? { botId: params.botId } : {}),
        item: params.item,
        ...(params.expectedVersion !== undefined
          ? { expectedVersion: params.expectedVersion }
          : {}),
        ...(params.title !== undefined ? { title: params.title } : {}),
        ...(params.description !== undefined ? { description: params.description } : {}),
        ...(params.doneMeans !== undefined ? { doneMeans: params.doneMeans } : {})
      },
      { failWhenDisconnected: true }
    )
    try {
      return itemOwnerEdit.interpret(reply)
    } catch (error) {
      return error instanceof Error ? error : new Error(String(error))
    }
  })
}

/** Reassigns an open item to another bot on the same host, or to the owner. */
export function reassignOwnerBotItem(
  client: RpcClient,
  params: {
    botId?: string
    item: string
    to: { kind: 'bot'; botId: string } | { kind: 'owner' }
  }
): Promise<BotItemWriteOutcome> {
  return write(async () => {
    const reply = await itemOwnerReassign.request(
      client,
      {
        ...(params.botId ? { botId: params.botId } : {}),
        item: params.item,
        assignee: params.to
      },
      { failWhenDisconnected: true }
    )
    try {
      itemOwnerReassign.interpret(reply)
      return null
    } catch (error) {
      return error instanceof Error ? error : new Error(String(error))
    }
  })
}

/** Appends a back-reference note when copying an item to another machine. */
export function buildCrossHostMoveDescription(
  description: string | null | undefined,
  sourceBotName: string,
  sourceHostLabel: string,
  sourceNumber: number
): string {
  const note = `Moved from ${sourceBotName} on ${sourceHostLabel} (#${sourceNumber})`
  const trimmed = description?.trim() ?? ''
  if (!trimmed) {
    return note
  }
  const combined = `${trimmed}\n\n---\n${note}`
  return combined.length <= BOT_ITEM_LIMITS.description ? combined : trimmed
}

export type CrossHostMoveOutcome =
  | { kind: 'done'; createdItem: BotItem; sourceCanceled: boolean }
  | { kind: 'failed'; message: string }

/** Cross-machine copy-and-close handoff: create on destination host first, then cancel on source host. */
export async function moveBotItemAcrossHosts(params: {
  sourceClient: RpcClient
  targetClient: RpcClient
  item: BotItem
  sourceBotName: string
  sourceHostLabel: string
  targetBotId: string
  targetBotName: string
  targetHostLabel: string
  cancelTakesNoReason: boolean
  requestId?: string
}): Promise<CrossHostMoveOutcome> {
  const startImmediately = params.item.status !== 'planned'
  const added = await addOwnerBotItem(params.targetClient, {
    botId: params.targetBotId,
    title: params.item.title,
    description: buildCrossHostMoveDescription(
      params.item.description,
      params.sourceBotName,
      params.sourceHostLabel,
      params.item.number
    ),
    ...(params.item.doneMeans ? { doneMeans: params.item.doneMeans } : {}),
    status: startImmediately ? 'working' : 'planned',
    startImmediately,
    ...(params.requestId ? { requestId: params.requestId } : {})
  })
  if (added.kind !== 'done') {
    const message =
      added.kind === 'refused'
        ? added.message
        : added.kind === 'unknown'
          ? `Connection to ${params.targetHostLabel} dropped while creating the moved task.`
          : `${params.targetHostLabel} is offline.`
    return { kind: 'failed', message }
  }
  const createdItem = added.value.item
  const reason = `Moved to ${params.targetBotName} on ${params.targetHostLabel} (#${createdItem.number})`
  const canceled = await setBotItemsStatus(
    params.sourceClient,
    [params.item.uid],
    'canceled',
    reason,
    params.cancelTakesNoReason
  )
  return {
    kind: 'done',
    createdItem,
    sourceCanceled: canceled.kind === 'done'
  }
}
