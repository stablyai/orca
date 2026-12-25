// What a teammate the bot is shared with never reads of its items: another agent's item it links.
import type { BotItem } from '../../../../shared/bots/bot-items'
import { actingTeammateOf } from '../../../bots/team-share/bot-share-chats'
import type { RpcContext } from '../core'

/** Another agent's linked item reads as one that can't be read. */
export function itemsForReader(
  items: readonly BotItem[],
  context: Pick<RpcContext, 'callerScope'>
): readonly BotItem[] {
  const share = actingTeammateOf(context)
  return share
    ? items.map((item) => ({
        ...item,
        links: item.links.map((link) =>
          link.kind === 'item' && link.item?.owner.botId !== share.botId
            ? { ...link, item: null }
            : link
        )
      }))
    : items
}
