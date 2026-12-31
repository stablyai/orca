import { useCallback, useState } from 'react'
import {
  clearActivityBotFilter,
  toggleActivityBotFilter,
  useActivityBotFilter
} from '../../activity/activity-bot-filter'

/** Activity's computer and bot filters. */
export function useHomeActivityHost() {
  const [hostId, setHostId] = useState<string | null>(null)
  const botKeys = useActivityBotFilter()
  const clearFilters = useCallback(() => {
    setHostId(null)
    clearActivityBotFilter()
  }, [])
  return {
    hostId,
    setHostId,
    botKeys,
    toggleBot: toggleActivityBotFilter,
    clearBots: clearActivityBotFilter,
    clearFilters
  }
}
