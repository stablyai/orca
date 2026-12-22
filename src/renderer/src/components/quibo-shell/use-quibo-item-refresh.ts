import { useCallback, useEffect, useRef } from 'react'
import { computersToRefresh, type QuiboActedItem } from './quibo-affected-computers'
import type { QuiboMachineOverview } from './quibo-shell-types'

/** Reads again every computer that shows an item, once an action has changed it. */
export function useQuiboItemRefresh({
  fleet,
  loadedComputerId,
  refreshFleetComputer,
  refreshLoaded
}: {
  fleet: readonly QuiboMachineOverview[]
  loadedComputerId: string | null
  refreshFleetComputer: (computerId: string) => Promise<void>
  refreshLoaded: () => Promise<void>
}): (item: QuiboActedItem) => Promise<void> {
  // Why: a poll can change the fleet while the action runs, so read it when the action ends.
  const fleetRef = useRef(fleet)
  useEffect(() => {
    fleetRef.current = fleet
  }, [fleet])

  return useCallback(
    async (item) => {
      const computerIds = computersToRefresh(item, fleetRef.current)
      await Promise.all([
        ...computerIds.map(refreshFleetComputer),
        loadedComputerId && computerIds.includes(loadedComputerId) ? refreshLoaded() : undefined
      ])
    },
    [refreshFleetComputer, refreshLoaded, loadedComputerId]
  )
}
