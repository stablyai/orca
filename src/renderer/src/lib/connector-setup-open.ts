// Whether a connector's "Add connector" setup dialog is on screen, so an account link it started is
// confirmed there instead of sending the owner to Settings, and connection reads stay live meanwhile.
import { useLayoutEffect } from 'react'

let confirmingCount = 0
let openCount = 0
let openedCount = 0

export function isConnectorSetupOpen(): boolean {
  return confirmingCount > 0
}

/** The setups opened so far; null while one is open. */
export function connectorSetupsSettled(): number | null {
  return openCount > 0 ? null : openedCount
}

function openSetup(confirmsLinks: boolean): () => void {
  openCount++
  openedCount++
  confirmingCount += confirmsLinks ? 1 : 0
  return () => {
    openCount--
    confirmingCount -= confirmsLinks ? 1 : 0
  }
}

/** Counts the calling setup dialog as open while `open` is true. `confirmsLinks`: it carries on from
 *  an account link that comes back through Orca. */
export function useConnectorSetupOpen(open: boolean, confirmsLinks = true): void {
  // Before the passive effects of what the dialog shows, whose first reads must see it open.
  useLayoutEffect(() => (open ? openSetup(confirmsLinks) : undefined), [open, confirmsLinks])
}
