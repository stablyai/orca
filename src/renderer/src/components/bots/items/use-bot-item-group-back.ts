import { useCallback, useEffect, useState } from 'react'
import { BOT_ITEM_GROUP_ROWS } from '../../../../../shared/bots/bot-item-groups'
import type { BotItem } from '../../../../../shared/bots/bot-items'
import { focusBotItemBackRow } from './bot-item-row-tab-stops'

export function useBotItemGroupBack(
  items: readonly BotItem[],
  focusUid: string | null | undefined,
  open: boolean,
  unfold: () => void,
  backFocused: () => void
) {
  // Back may resolve after mount, once every visible member has reported.
  const focusIndex = focusUid ? items.findIndex((item) => item.uid === focusUid) : -1
  const backItem = items[focusIndex]
  const [shown, setShown] = useState(BOT_ITEM_GROUP_ROWS)
  if (focusIndex >= shown) {
    setShown(focusIndex + 1)
  }
  useEffect(() => {
    if (backItem && !open) {
      unfold()
    }
  }, [backItem, open, unfold])
  const backRowRef = useCallback(
    (node: HTMLElement | null) => {
      if (node) {
        focusBotItemBackRow(node)
        backFocused()
      }
    },
    [backFocused]
  )
  return { backItem, backRowRef, shown, setShown }
}
