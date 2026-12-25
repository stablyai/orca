import { createContext, useContext } from 'react'
import { liveRailClock } from './mobile-native-chat-live-rail-copy'

// Roster updates can replace every worker without changing either clock.
export const SheetClock = createContext({ now: 0, hostNow: 0 })

export function ElapsedTime({ startedAt, host = false }: { startedAt: number; host?: boolean }) {
  const { now, hostNow } = useContext(SheetClock)
  return liveRailClock((host ? hostNow : now) - startedAt)
}
