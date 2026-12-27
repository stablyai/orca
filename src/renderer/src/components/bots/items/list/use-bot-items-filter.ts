import { useState } from 'react'
import {
  BOT_ITEM_NO_FILTER,
  type BotItemFilter
} from '../../../../../../shared/bots/bot-item-groups'

// Each panel's filter for the app session, like its open item: a workspace switch unmounts the panel,
// and Back from the item it reopens returns to the list that item was opened from.
const filterByPanel = new Map<string, BotItemFilter>()

/** The Items filter of the bot or group panel `panelKey` names. Mount one panel per key. */
export function useBotItemsFilter(
  panelKey: string
): [BotItemFilter, (filter: BotItemFilter) => void] {
  const [filter, setFilter] = useState(() => filterByPanel.get(panelKey) ?? BOT_ITEM_NO_FILTER)
  return [
    filter,
    (next) => {
      filterByPanel.set(panelKey, next)
      setFilter(next)
    }
  ]
}
