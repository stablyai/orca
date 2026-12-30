import { useState } from 'react'
import { BOT_ITEM_NO_FILTER, type BotItemFilter } from '#shared/bots/bot-item-groups'
import type { BotChatPersonPick } from '#shared/bots/chats/bot-chat-people'

// Each panel's filters for the app session, like its open item: a workspace switch unmounts the panel,
// and Back from the item it reopens returns to the list that item was opened from.
const filterByPanel = new Map<string, BotItemFilter>()
const personByPanel = new Map<string, BotChatPersonPick | null>()

function useKeptForSession<T>(
  kept: Map<string, T>,
  panelKey: string,
  start: T
): [T, (value: T) => void] {
  const [value, setValue] = useState(() => kept.get(panelKey) ?? start)
  return [
    value,
    (next) => {
      kept.set(panelKey, next)
      setValue(next)
    }
  ]
}

/** The Items filter of the bot or group panel `panelKey` names. Mount one panel per key. */
export function useBotItemsFilter(
  panelKey: string
): [BotItemFilter, (filter: BotItemFilter) => void] {
  return useKeptForSession(filterByPanel, panelKey, BOT_ITEM_NO_FILTER)
}

/** The person last picked in a shared bot's Items or Chats, each by its own `panelKey`; null until one
 *  is. `botPersonPick` drops one the bot is no longer shared with. */
export function useBotPersonFilter(
  panelKey: string
): [BotChatPersonPick | null, (pick: BotChatPersonPick | null) => void] {
  return useKeptForSession(personByPanel, panelKey, null)
}
