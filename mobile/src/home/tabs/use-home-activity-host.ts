import { useCallback, useState } from 'react'

/** Activity's computer filter; Feed's "N more waiting" clears it to all computers. */
export function useHomeActivityHost(openTab: () => void) {
  const [hostId, setHostId] = useState<string | null>(null)
  const seeAllAsks = useCallback(() => {
    setHostId(null)
    openTab()
  }, [openTab])
  return { hostId, setHostId, seeAllAsks }
}
