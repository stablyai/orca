import { useEffect, useEffectEvent } from 'react'
import { ORCA_RENDERER_UNLOAD_PREVENTED_EVENT } from '#shared/app-lifecycle/shutdown/renderer-shutdown-events'
import { onWindowCloseCancelled } from './window-close-request-coordinator'

/** While `isRestarting`: the user, or a save that failed, kept Orca open. */
export function useRestartCancelled(isRestarting: boolean, onCancelled: () => void): void {
  const handleCancelled = useEffectEvent(onCancelled)
  useEffect(() => {
    if (!isRestarting) {
      return
    }
    const unsubscribe = onWindowCloseCancelled(handleCancelled)
    // Cancelled in another window.
    window.addEventListener(ORCA_RENDERER_UNLOAD_PREVENTED_EVENT, handleCancelled)
    return () => {
      unsubscribe()
      window.removeEventListener(ORCA_RENDERER_UNLOAD_PREVENTED_EVENT, handleCancelled)
    }
  }, [isRestarting])
}
