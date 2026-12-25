import type { BrowserHostLeaseState } from '../leases/browser-host-lease-records'
import { findBrowserHostLeaseStateByGeneration } from '../leases/browser-host-lease-state-resolution'
import type {
  BrowserClientPageAuthority,
  BrowserHostPagePlacementRegistry
} from './browser-host-page-placement'
import type { RuntimeBrowserClientPlacement } from '../../../../shared/browser/client-hosting/runtime-browser-placement'

export function requireLiveBrowserClientPage(
  placements: BrowserHostPagePlacementRegistry,
  leasesByKey: ReadonlyMap<string, BrowserHostLeaseState>,
  authority: BrowserClientPageAuthority
): RuntimeBrowserClientPlacement {
  const placement = placements.requireClientPage(authority)
  const { state: lease, hasClientId } = findBrowserHostLeaseStateByGeneration(
    leasesByKey,
    authority.browserHostClientId,
    authority.browserHostGeneration
  )
  if (!lease) {
    throw new Error(hasClientId ? 'browser_host_lease_stale' : 'browser_host_lease_required')
  }
  if (lease.status !== 'active') {
    throw new Error('browser_host_lease_reconnecting')
  }
  return placement
}
