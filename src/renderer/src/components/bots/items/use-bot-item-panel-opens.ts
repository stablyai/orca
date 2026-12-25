import type { Bot } from '../../../../../shared/bot-types'
import { BOT_ITEM_GROUP_IDS } from '../../../../../shared/bots/bot-item-groups'
import { botItemWalkReturnRow } from '../../../../../shared/bots/items/bot-item-walk'
import type { BotItem } from '../../../../../shared/bots/items/bot-items'
import { focusRetainedItemPane, openNeedsYouItem } from './bot-item-beside-chat-open'
import { useBotItemOpenRequest } from './bot-item-open'
import { supersedeItemOpen } from './newest-item-open'
import type { BotItemWalkList, BotItemWalkState } from './use-bot-item-walk'
import type { BotItemsShownList } from './use-bot-items-shown-list'

/** How a bot's panel opens an item, from its own rows or another surface's request, and leaves it. */
export function useBotItemPanelOpens({
  bot,
  list,
  walk,
  walkList,
  setReturnTo
}: {
  bot: Bot
  list: Pick<BotItemsShownList, 'groups'>
  walk: BotItemWalkState
  walkList: BotItemWalkList
  setReturnTo: (uid: string | null) => void
}): { openListed: (item: BotItem) => void; back: () => void } {
  const openItem = (uid: string): void => {
    setReturnTo(null)
    walk.open(uid)
  }
  // A chat's item chip asks for an item: open it here when it is this bot's.
  useBotItemOpenRequest(bot, (uid, _ownerBotId, trigger) => {
    const retained = walk.uid !== null
    openItem(uid)
    if (retained && trigger !== undefined) {
      focusRetainedItemPane(trigger)
    }
  })
  return {
    // A Needs you item brings the chat that asked it in front beside it.
    openListed: (item) => {
      if (list.groups.needs_you.some((each) => each.uid === item.uid)) {
        openNeedsYouItem(bot, item, () => openItem(item.uid))
      } else {
        supersedeItemOpen()
        openItem(item.uid)
      }
    },
    back: () => {
      supersedeItemOpen()
      const left = walk.close()
      const listed = BOT_ITEM_GROUP_IDS.flatMap((id) => walkList.groups[id].map((item) => item.uid))
      setReturnTo(left ? botItemWalkReturnRow(left.walk, left.uid, listed) : null)
    }
  }
}
