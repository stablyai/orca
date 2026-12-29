import { useCallback, useState } from 'react'

export type HomeSessionsSegment = 'sessions' | 'workspaces'

/** The tab opens on Sessions; Feed's "See all" on its agents returns it there. */
export function useHomeSessionsSegment(openTab: () => void) {
  const [segment, setSegment] = useState<HomeSessionsSegment>('sessions')
  const seeAllAgents = useCallback(() => {
    setSegment('sessions')
    openTab()
  }, [openTab])
  return { segment, setSegment, seeAllAgents }
}
