import { useCallback, useEffect, useState } from 'react'
import {
  loadHomeFleetCoordinator,
  loadHomeFleetView,
  saveHomeFleetCoordinator,
  saveHomeFleetView,
  type HomeFleetView
} from '../../storage/preferences'

/** Hosts or Resources, and the coordinator picked, as this device last left Home's Fleet tab. */
export function useHomeFleetChoice(): {
  view: HomeFleetView
  pickView: (view: HomeFleetView) => void
  coordinator: string | null
  pickCoordinator: (hostId: string) => void
} {
  const [view, setView] = useState<HomeFleetView | null>(null)
  const [coordinator, setCoordinator] = useState<string | null>(null)
  useEffect(() => {
    let live = true
    void Promise.all([loadHomeFleetView(), loadHomeFleetCoordinator()]).then(([saved, picked]) => {
      if (live) {
        setView((current) => current ?? saved)
        setCoordinator((current) => current ?? picked)
      }
    })
    return () => {
      live = false
    }
  }, [])
  const pickView = useCallback((next: HomeFleetView) => {
    setView(next)
    void saveHomeFleetView(next)
  }, [])
  const pickCoordinator = useCallback((hostId: string) => {
    setCoordinator(hostId)
    void saveHomeFleetCoordinator(hostId)
  }, [])
  return { view: view ?? 'hosts', pickView, coordinator, pickCoordinator }
}
