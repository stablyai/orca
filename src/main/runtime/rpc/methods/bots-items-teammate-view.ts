// What a teammate the bot is shared with never reads of its items: the owner's own words.
import type { BotItem, BotItemEvent } from '../../../../shared/bots/bot-items'
import { actingTeammateOf } from '../../../bots/team-share/bot-share-chats'
import type { RpcContext } from '../core'

type Reader = Pick<RpcContext, 'callerScope'>

const withoutRequest = <T extends object>(origin: T) => ({ ...origin, request: null })

export function itemsForReader(items: readonly BotItem[], context: Reader): readonly BotItem[] {
  return actingTeammateOf(context)
    ? items.map((item) => (item.origin ? { ...item, origin: withoutRequest(item.origin) } : item))
    : items
}

/** A `made` event carries its item's origin too. */
export function itemEventsForReader(
  events: readonly BotItemEvent[],
  context: Reader
): readonly BotItemEvent[] {
  return actingTeammateOf(context)
    ? events.map((event) => {
        const { origin } = event.data
        return typeof origin === 'object' && origin
          ? { ...event, data: { ...event.data, origin: withoutRequest(origin) } }
          : event
      })
    : events
}
