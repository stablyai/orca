import { useEffect, useState } from 'react'
import { BOT_ITEM_NO_FILTER, type BotItemFilter } from '#shared/bots/bot-item-groups'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { hasOpenBotItem } from '../use-bot-item-walk'

// Each panel's filter for the app session, like its open item: a workspace switch unmounts the panel,
// and Back from the item it reopens returns to the list that item was opened from.
const filterByPanel = new Map<string, BotItemFilter>()

/** The Items filter of the bot or group panel `panelKey` names. Mount one panel per key. */
export function useBotItemsFilter(
  panelKey: string
): [BotItemFilter, (filter: BotItemFilter) => void] {
  const saved = useAppStoreKey('settings', (settings) =>
    settings ? settings.botItemsNeedsYouOnly !== false : null
  )
  // Restore the exact filter under an open item, including its Closed page loader.
  const [filter, setFilter] = useState<BotItemFilter | null>(() => {
    const previous = filterByPanel.get(panelKey)
    if (previous && hasOpenBotItem(panelKey)) {
      return previous
    }
    return saved === null ? null : { ...(previous ?? BOT_ITEM_NO_FILTER), needsYou: saved }
  })
  if (filter === null && saved !== null) {
    setFilter({ ...(filterByPanel.get(panelKey) ?? BOT_ITEM_NO_FILTER), needsYou: saved })
  }
  useEffect(() => {
    if (filter) {
      filterByPanel.set(panelKey, filter)
    }
  }, [panelKey, filter])
  return [filter ?? { ...BOT_ITEM_NO_FILTER, needsYou: true }, setFilter]
}
