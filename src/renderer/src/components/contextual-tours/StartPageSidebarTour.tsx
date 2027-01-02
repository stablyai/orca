import { useEffect, useState } from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useWorkspaceListRegionPresent } from '../app-rail/workspace-list-region-presence'
import { useContextualTour } from './use-contextual-tour'

// Setup fades out and the page settles before the tour draws the eye.
const SETTLE_MS = 700

/** Starts the sidebar tour before a first workspace exists to start it. Mount only while the start page shows. */
export function StartPageSidebarTour(): null {
  const sidebarOpen = useAppStoreKey('sidebarOpen')
  const listPresent = useWorkspaceListRegionPresent()
  const splitTourStarted = useAppStoreKey('contextualToursStartedThisSession', (started) =>
    started.includes('workspace-agent-sessions')
  )
  const settingUp = useAppStoreKey('contextualToursOnboardingVisible')
  const [settled, setSettled] = useState(false)
  useEffect(() => {
    if (settingUp) {
      return
    }
    const timer = window.setTimeout(() => setSettled(true), SETTLE_MS)
    return () => window.clearTimeout(timer)
  }, [settingUp])
  useContextualTour(
    'unified-sidebar',
    sidebarOpen && listPresent,
    undefined,
    // Counted as used once an agent runs, not for seeing an empty list.
    { interactionActive: false, held: splitTourStarted || !settled }
  )
  return null
}
