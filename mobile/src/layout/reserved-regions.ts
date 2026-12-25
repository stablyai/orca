import { useSyncExternalStore } from 'react'
import { OrcaReservedRegions, type ReservedRegions } from '../../modules/orca-reserved-regions/src'

const NO_REGIONS: ReservedRegions = { divisions: [], occlusions: [] }

let current = NO_REGIONS
const listeners = new Set<() => void>()
let observing = false

// Why: one app-lifetime native subscription; restarting it would report no regions until the
// next layout pass.
function observeRegions(): void {
  if (!observing && OrcaReservedRegions) {
    observing = true
    OrcaReservedRegions.addListener('onChange', (regions) => {
      current = regions
      for (const notify of listeners) {
        notify()
      }
    })
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  observeRegions()
  return () => {
    listeners.delete(listener)
  }
}

/** The window's active reserved regions in window points; none before iOS 27.1. */
export function useReservedRegions(): ReservedRegions {
  return useSyncExternalStore(
    subscribe,
    () => current,
    () => NO_REGIONS
  )
}

/**
 * What a header may share the top strip beside: only a fold-division device's (iPhone Duo) camera.
 * Keeps out the status-bar-edge rect iPadOS 27.1 appears to report (inferred from a screenshot).
 */
export function useTopChromeOcclusions(): ReservedRegions['occlusions'] {
  const { hasFoldDivision, occlusions } = useReservedRegions()
  return hasFoldDivision ? occlusions : NO_REGIONS.occlusions
}

/** App-lifetime: the window's keyboard overlap whenever it changes, including while an iPad window is resized. */
export function subscribeKeyboardInset(listener: (keyboardInset: number) => void): void {
  // Why: any listener starts the native probes, and the regions are first reported only once.
  observeRegions()
  OrcaReservedRegions?.addListener('onKeyboardInsetChange', ({ keyboardInset }) =>
    listener(keyboardInset)
  )
}
