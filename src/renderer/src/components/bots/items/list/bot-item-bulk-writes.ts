import { botRefKey, callBotRpc, type BotRef } from '@/lib/bot-hosts'
import {
  BOTS_ITEM_CANCEL_NO_REASON_CAPABILITY,
  BOTS_ITEM_OWNER_STATUS_VERSION_CAPABILITY
} from '#shared/bot-runtime-capabilities'
import { botItemStatusFields } from '../../../../../../shared/bots/items/bot-item-status-fields'
import type { BotItem, BotItemStatus } from '../../../../../../shared/bots/items/bot-items'
import { botHostTakes } from '../../hosts/bot-host-capability'

/** Items by the bot that holds them, for one write per bot: a host takes only its bot's items. `bot`
 *  is their one bot, or each item's own in a group's merged list. */
export function botItemsByBot<I extends Pick<BotItem, 'uid'>>(
  items: readonly I[],
  bot: BotRef | ((item: I) => BotRef)
): [BotRef, I[]][] {
  const groups = new Map<string, [BotRef, I[]]>()
  for (const item of items) {
    const ref = typeof bot === 'function' ? bot(item) : bot
    const key = botRefKey(ref)
    const group = groups.get(key) ?? [ref, []]
    group[1].push(item)
    groups.set(key, group)
  }
  return [...groups.values()]
}

export function supportsVersionedItemStatus(bot: BotRef): boolean {
  return botHostTakes(bot, BOTS_ITEM_OWNER_STATUS_VERSION_CAPABILITY)
}

/** One status for any number of items: one mail per chat, so one turn for the bot. `note`: Cancel's
 *  reason, or what Waiting waits on. */
export function setBotItemsStatus(
  bot: BotRef,
  items: readonly string[] | { item: string; expectedVersion: number },
  status: BotItemStatus,
  note?: string
): Promise<unknown> {
  return callBotRpc(bot, 'bots.items.owner.status', {
    botId: bot.id,
    items,
    ...botItemStatusFields(status, note, botHostTakes(bot, BOTS_ITEM_CANCEL_NO_REASON_CAPABILITY))
  })
}

/** Snoozes items until `until`, or brings them back with null; no mail. Each carries the newest
 *  change by the bot that this view showed, so the host refuses a snooze over something new. */
export function snoozeBotItems(
  bot: BotRef,
  items: readonly Pick<BotItem, 'uid' | 'othersLastEventId'>[],
  until: number | null
): Promise<unknown> {
  return callBotRpc(bot, 'bots.items.owner.snooze', {
    botId: bot.id,
    items: items.map(({ uid: item, othersLastEventId }) => ({ item, othersLastEventId })),
    until
  })
}
