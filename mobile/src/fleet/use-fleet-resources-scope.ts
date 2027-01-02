import { useCallback, useEffect, useState } from 'react'
import {
  loadFleetResourcesScope,
  saveFleetResourcesScope,
  type FleetResourcesScope
} from '../storage/preferences'

/** This workspace or All, as this device last left Resources opened from a workspace; null while
 *  the saved choice loads, so a device that left All never flashes This workspace. */
export function useFleetResourcesScope(): {
  scope: FleetResourcesScope | null
  pick: (scope: FleetResourcesScope) => void
} {
  const [scope, setScope] = useState<FleetResourcesScope | null>(null)
  const [loaded, setLoaded] = useState(false)
  useEffect(() => {
    let live = true
    void loadFleetResourcesScope().then((saved) => {
      if (live) {
        setScope((current) => current ?? saved)
        setLoaded(true)
      }
    })
    return () => {
      live = false
    }
  }, [])
  const pick = useCallback((next: FleetResourcesScope) => {
    setScope(next)
    void saveFleetResourcesScope(next)
  }, [])
  return { scope: scope ?? (loaded ? 'workspace' : null), pick }
}
