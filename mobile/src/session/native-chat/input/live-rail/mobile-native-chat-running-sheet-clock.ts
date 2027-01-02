import { createContext, useContext } from 'react'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { formatTimeAgo } from '../../../../worktree/agent-lineage/agent-row-display'
import { liveRailClock } from './mobile-native-chat-live-rail-copy'

// Roster updates can replace every worker without changing either clock.
export const SheetClock = createContext({ now: 0, hostNow: 0 })

export function ElapsedTime({ startedAt, host = false }: { startedAt: number; host?: boolean }) {
  const { now, hostNow } = useContext(SheetClock)
  return liveRailClock((host ? hostNow : now) - startedAt)
}

/** How long a worker that isn't running has been in its state, in the phone's list ages ("2d"). */
export function StateAge({ at }: { at: number }) {
  return formatTimeAgo(at, useContext(SheetClock).now, useMobileTranslation())
}
