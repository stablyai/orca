import { useCallback, useState } from 'react'
import {
  clearActivityBotFilter,
  toggleActivityBotFilter,
  useActivityBotFilter
} from '../../activity/activity-bot-filter'

/** Activity's computer and bot filters; Feed's "N more waiting" clears both to all asks. */
export function useHomeActivityHost(openTab: () => void) {
  const [hostId, setHostId] = useState<string | null>(null)
  const botKeys = useActivityBotFilter()
  const seeAllAsks = useCallback(() => {
    setHostId(null)
    clearActivityBotFilter()
    openTab()
  }, [openTab])
  return {
    hostId,
    setHostId,
    botKeys,
    toggleBot: toggleActivityBotFilter,
    clearBots: clearActivityBotFilter,
    seeAllAsks
  }
}
