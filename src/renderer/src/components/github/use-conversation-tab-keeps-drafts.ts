import { useState } from 'react'
import type { ItemDialogTab } from './github-work-item-identity'

/** True after a first visit: unsent text survives a tab change, an unvisited tab costs nothing. */
export function useConversationTabKeepsDrafts(
  tab: ItemDialogTab,
  detailsCacheKey: string | null
): true | undefined {
  const [visitedKey, setVisitedKey] = useState<string | null>()
  if (tab === 'conversation' && visitedKey !== detailsCacheKey) {
    setVisitedKey(detailsCacheKey)
  }
  return visitedKey === detailsCacheKey || undefined
}
