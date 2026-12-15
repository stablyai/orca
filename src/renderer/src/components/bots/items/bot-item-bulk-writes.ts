import { botRefKey, callBotRpc, type BotRef } from '@/lib/bot-hosts'
import { isSharedBotHost } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import {
  BOTS_ITEM_CANCEL_NO_REASON_CAPABILITY,
  BOTS_ITEM_DELETE_CAPABILITY
} from '../../../../../shared/bot-runtime-capabilities'
import { botItemStatusFields } from '../../../../../shared/bots/bot-item-status-fields'
import {
  BOT_ITEM_LIMITS,
  type BotItem,
  type BotItemStatus
} from '../../../../../shared/bots/bot-items'
import { botHostTakes } from '../bot-host-capability'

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

/** One status for any number of items: one mail per chat, so one turn for the bot. `note`: Cancel's
 *  reason, or what Waiting waits on. */
export function setBotItemsStatus(
  bot: BotRef,
  uids: readonly string[],
  status: BotItemStatus,
  note?: string
): Promise<unknown> {
  return callBotRpc(bot, 'bots.items.owner.status', {
    botId: bot.id,
    items: uids,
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

/** True when the item's host advertises permanent deletion and belongs to this user (not a shared bot). */
export function canDeleteClosedBotItems(bot: BotRef): boolean {
  return !isSharedBotHost(bot.hostId) && botHostTakes(bot, BOTS_ITEM_DELETE_CAPABILITY)
}

/** Permanently deletes closed items for the owner; open items are refused by the host. */
export function deleteBotItems(
  bot: BotRef,
  uids: readonly string[]
): Promise<{ deleted: string[] }> {
  return callBotRpc(bot, 'bots.items.owner.delete', {
    botId: bot.id,
    items: uids
  })
}

/** Deletes closed items across owning bots, chunking each bot to the RPC batch limit (200) and
 *  collecting all deleted UIDs even when another bot or a later chunk fails. */
export async function deleteBotItemsAcrossBots<I extends Pick<BotItem, 'uid'>>(
  items: readonly I[],
  botOf: BotRef | ((item: I) => BotRef)
): Promise<{ deleted: ReadonlySet<string>; failed: boolean; firstError?: unknown }> {
  const deleted = new Set<string>()
  const settled = await Promise.allSettled(
    botItemsByBot(items, botOf).map(async ([ref, mine]) => {
      const uids = mine.map((item) => item.uid)
      for (let i = 0; i < uids.length; i += BOT_ITEM_LIMITS.ownerBatchMax) {
        const res = await deleteBotItems(ref, uids.slice(i, i + BOT_ITEM_LIMITS.ownerBatchMax))
        for (const uid of res.deleted) {
          deleted.add(uid)
        }
      }
    })
  )
  const failed = settled.find(
    (entry): entry is PromiseRejectedResult => entry.status === 'rejected'
  )
  return failed ? { deleted, failed: true, firstError: failed.reason } : { deleted, failed: false }
}
