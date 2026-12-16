import type { Translate } from '@/i18n/use-translate'
import { botRefKey, callBotRpc, type BotRef } from '@/lib/bot-hosts'
import { BOTS_ITEM_CANCEL_NO_REASON_CAPABILITY } from '../../../../../shared/bot-runtime-capabilities'
import { botItemStatusFields } from '../../../../../shared/bots/bot-item-status-fields'
import type { BotItem, BotItemStatus } from '../../../../../shared/bots/bot-items'
import { botHostTakes } from '../bot-host-capability'
import { botErrorMessage } from '../bot-presentation'

export class BotItemOwnerChanged extends Error {}

export function botItemWriteError(error: unknown, t: Translate): string {
  return error instanceof BotItemOwnerChanged
    ? t(
        'bots.items.snooze.ownerChanged',
        'An item moved or is no longer available. Select the items again.'
      )
    : botErrorMessage(error)
}

export function botItemOwnerKeys(groups: [BotRef, BotItem[]][]): ReadonlyMap<string, string> {
  const owners = new Map<string, string>()
  for (const [ref, mine] of groups) {
    const key = botRefKey(ref)
    for (const item of mine) {
      owners.set(item.uid, key)
    }
  }
  return owners
}

/** Items by the bot that holds them, for one write per bot: a host takes only its bot's items. `bot`
 *  is their one bot, or each item's own in a group's merged list. */
export function botItemsByBot<I extends Pick<BotItem, 'uid'>>(
  items: readonly I[],
  bot: BotRef | ((item: I) => BotRef | null),
  expected?: ReadonlyMap<string, string>
): [BotRef, I[]][] {
  const groups = new Map<string, [BotRef, I[]]>()
  for (const item of items) {
    const ref = typeof bot === 'function' ? bot(item) : bot
    if (!ref || (expected && expected.get(item.uid) !== botRefKey(ref))) {
      throw new BotItemOwnerChanged()
    }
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
