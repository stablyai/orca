import { callBotRpc } from '@/lib/bot-hosts'
import type { Bot } from '../../../../../shared/bot-types'
import { BOT_ITEM_LIMITS, type BotItem } from '../../../../../shared/bots/bot-items'
import { createBotItem, type BotItemOwnerAddResult } from './bot-item-owner-writes'

export type CrossHostMoveInput = {
  sourceBot: Bot
  sourceHostLabel: string
  targetBot: Bot
  targetHostLabel: string
  item: BotItem
  requestId?: string
}

/**
 * Moves a task to a bot on a different machine via copy-and-close handoff:
 * 1) Creates the item on the target host with a back-reference note (omitted if it would exceed the description limit).
 * 2) Cancels the source item with a forward-reference note pointing to the new item number.
 */
export async function moveBotItemAcrossHosts(
  input: CrossHostMoveInput
): Promise<BotItemOwnerAddResult> {
  const { sourceBot, sourceHostLabel, targetBot, targetHostLabel, item } = input
  const backRef = `Moved from ${sourceBot.name} on ${sourceHostLabel} (#${item.number}).`
  const trimmedDesc = item.description?.trim()
  const withBackRef = trimmedDesc ? `${trimmedDesc}\n\n${backRef}` : backRef
  const description =
    withBackRef.length <= BOT_ITEM_LIMITS.description ? withBackRef : (trimmedDesc ?? backRef)
  const startImmediately = item.status !== 'planned'
  const created = await createBotItem(targetBot, {
    title: item.title,
    description,
    ...(item.doneMeans ? { doneMeans: item.doneMeans } : {}),
    status: startImmediately ? 'working' : 'planned',
    startImmediately,
    ...(input.requestId ? { requestId: input.requestId } : {})
  })
  const forwardRef = `Moved to ${targetBot.name} on ${targetHostLabel} (#${created.item.number}).`
  await callBotRpc(sourceBot, 'bots.items.owner.status', {
    botId: sourceBot.id,
    items: [item.uid],
    status: 'canceled',
    reason: forwardRef
  })
  return created
}
