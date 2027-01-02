// The item last opened in each bot's or group's Items list, kept for the app session like its filter and
// open item: Back marks its row so the owner finds their place, until they clear it or open another.
import { useCallback, useEffect, useState } from 'react'

const lastViewedByPanel = new Map<string, string>()

/** Marks `viewedUid` once it is open and keeps it after Back closes it; the mark outlives a remounted panel. */
export function useBotItemsLastViewed(
  panelKey: string,
  viewedUid: string | null
): { lastViewedUid: string | null; clearLastViewed: () => void } {
  const [lastViewedUid, setLastViewedUid] = useState(() => lastViewedByPanel.get(panelKey) ?? null)
  useEffect(() => {
    if (viewedUid === null || lastViewedByPanel.get(panelKey) === viewedUid) {
      return
    }
    lastViewedByPanel.set(panelKey, viewedUid)
    setLastViewedUid(viewedUid)
  }, [panelKey, viewedUid])
  const clearLastViewed = useCallback(() => {
    lastViewedByPanel.delete(panelKey)
    setLastViewedUid(null)
  }, [panelKey])
  return { lastViewedUid, clearLastViewed }
}
