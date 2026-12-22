// Whether a connector's "Add connector" setup dialog is on screen, so an account link it started is
// confirmed there instead of sending the owner to Settings, and connection reads stay live meanwhile.
import { useLayoutEffect } from 'react'

let openCount = 0
let confirmingCount = 0
let changeCount = 0

export function isAnyConnectorSetupOpen(): boolean {
  return openCount > 0
}

/** How often a setup opened or closed. */
export function connectorSetupChanges(): number {
  return changeCount
}

/** Whether an open setup confirms an account link that comes back through Orca. */
export function isConnectorSetupOpen(): boolean {
  return confirmingCount > 0
}

/** Counts the calling setup dialog as open while `open` is true. */
export function useConnectorSetupOpen(open: boolean, confirmsLinks = true): void {
  // Before the passive effects of what the dialog shows, whose first reads must see it open.
  useLayoutEffect(() => {
    if (!open) {
      return
    }
    const confirming = confirmsLinks ? 1 : 0
    openCount++
    confirmingCount += confirming
    changeCount += 1
    return () => {
      openCount--
      confirmingCount -= confirming
      changeCount += 1
    }
  }, [open, confirmsLinks])
}
