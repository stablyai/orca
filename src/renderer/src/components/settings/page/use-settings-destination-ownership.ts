import { useCallback, useRef } from 'react'
import type { SettingsNavDrawerHandle } from './settings-nav-drawer-handle'

/**
 * Ownership of Settings' pending navigation work. A target id is not an owner: every writer of the
 * pending refs claims a generation first, so a stale outcome for the same target can't clear a newer one.
 */
export function useSettingsDestinationOwnership() {
  const pendingGenRef = useRef<number | null>(null)
  const counterRef = useRef(0)
  const claimDestinationGeneration = useCallback((): number => {
    counterRef.current += 1
    pendingGenRef.current = counterRef.current
    return counterRef.current
  }, [])
  // The compact shell's focus settlement listens here; a ref call, never a render.
  const destinationProgressRef = useRef<(() => void) | null>(null)
  const notifyDestinationProgress = useCallback((): void => {
    destinationProgressRef.current?.()
  }, [])
  const navDrawerRef = useRef<SettingsNavDrawerHandle | null>(null)
  return {
    pendingGenRef,
    claimDestinationGeneration,
    destinationProgressRef,
    notifyDestinationProgress,
    navDrawerRef
  }
}
