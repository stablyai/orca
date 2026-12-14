import { useCallback, useState } from 'react'
import type { MobileBotGroupSession } from './MobileBotGroupTurns'

export function useMobileBotGroupSessions() {
  const [sessions, setSessions] = useState<ReadonlyMap<string, MobileBotGroupSession>>(new Map())
  const report = useCallback(
    (id: string, session: MobileBotGroupSession | null) =>
      setSessions((previous) => {
        const next = new Map(previous)
        if (session) {
          next.set(id, session)
        } else {
          next.delete(id)
        }
        return next
      }),
    []
  )
  return { sessions, report }
}
