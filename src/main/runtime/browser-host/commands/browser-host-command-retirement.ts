import type { BrowserHostLeaseState } from '../leases/browser-host-lease-records'
import { findBrowserHostLeaseStateByGeneration } from '../leases/browser-host-lease-state-resolution'
import type { BrowserPageRetirement } from '../reconciliation/browser-host-page-placement'

export function retireClientPageCommandLedger(
  leasesByKey: ReadonlyMap<string, BrowserHostLeaseState>,
  retirement: BrowserPageRetirement
): void {
  if (retirement.placement.kind !== 'client') {
    return
  }
  const { state } = findBrowserHostLeaseStateByGeneration(
    leasesByKey,
    retirement.placement.browserHostClientId,
    retirement.placement.browserHostGeneration
  )
  state?.commandLedger?.retirePage(
    retirement.browserPageId,
    retirement.placement.pageHostGeneration
  )
}
