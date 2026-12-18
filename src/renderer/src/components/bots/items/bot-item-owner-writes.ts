import { callBotRpc, type BotRef } from '@/lib/bot-hosts'
import type { BotItem } from '../../../../../shared/bots/bot-items'

export type BotItemOwnerAddResult = {
  item: BotItem
  eventId: string | null
  woke: boolean
}

export type BotItemOwnerEditResult = {
  item: BotItem
  eventId: string | null
  woke: boolean
}

/** Creates an item for `bot` on its owning host, optionally waking its Home Chat immediately. */
export function createBotItem(
  bot: BotRef,
  params: {
    title: string
    description?: string
    doneMeans?: string
    status?: 'planned' | 'working'
    startImmediately?: boolean
    chatId?: string
    requestId?: string
  }
): Promise<BotItemOwnerAddResult> {
  return callBotRpc<BotItemOwnerAddResult>(bot, 'bots.items.owner.add', {
    botId: bot.id,
    ...params
  })
}

/** Edits an existing item's title, description, or doneMeans on its owning host. */
export function editBotItem(
  bot: BotRef,
  uid: string,
  params: {
    expectedVersion?: number
    title?: string
    description?: string
    doneMeans?: string
  }
): Promise<BotItemOwnerEditResult> {
  return callBotRpc<BotItemOwnerEditResult>(bot, 'bots.items.owner.edit', {
    botId: bot.id,
    item: uid,
    ...params
  })
}
