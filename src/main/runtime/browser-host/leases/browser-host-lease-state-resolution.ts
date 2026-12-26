import {
  browserHostLeaseKey,
  type BrowserHostLeaseIdentity,
  type BrowserHostLeaseState
} from './browser-host-lease-records'

export function requireBrowserHostLeaseState(
  authorityEpoch: string,
  leasesByKey: ReadonlyMap<string, BrowserHostLeaseState>,
  identity: BrowserHostLeaseIdentity
): BrowserHostLeaseState {
  if (identity.authorityEpoch !== authorityEpoch) {
    throw new Error('browser_host_lease_stale')
  }
  const state = leasesByKey.get(browserHostLeaseKey(identity))
  if (!state) {
    throw new Error('browser_host_lease_required')
  }
  if (
    state.lease.browserHostGeneration !== identity.browserHostGeneration ||
    state.lease.pairedDeviceId !== identity.pairedDeviceId
  ) {
    throw new Error('browser_host_lease_stale')
  }
  if (state.status !== 'active') {
    throw new Error('browser_host_lease_reconnecting')
  }
  return state
}

/** Generations are server-unique, so a page placement's (clientId, generation) names one lease. */
export function findBrowserHostLeaseStateByGeneration(
  leasesByKey: ReadonlyMap<string, BrowserHostLeaseState>,
  browserHostClientId: string,
  browserHostGeneration: number
): { state?: BrowserHostLeaseState; hasClientId: boolean } {
  let hasClientId = false
  for (const state of leasesByKey.values()) {
    if (state.lease.browserHostClientId !== browserHostClientId) {
      continue
    }
    hasClientId = true
    if (state.lease.browserHostGeneration === browserHostGeneration) {
      return { state, hasClientId: true }
    }
  }
  return { hasClientId }
}

export function requireBrowserHostLeaseStateByGeneration(
  authorityEpoch: string,
  leasesByKey: ReadonlyMap<string, BrowserHostLeaseState>,
  placement: Pick<BrowserHostLeaseIdentity, 'browserHostClientId' | 'browserHostGeneration'>
): BrowserHostLeaseState {
  const { state } = findBrowserHostLeaseStateByGeneration(
    leasesByKey,
    placement.browserHostClientId,
    placement.browserHostGeneration
  )
  if (!state) {
    throw new Error('browser_host_unavailable')
  }
  return requireBrowserHostLeaseState(authorityEpoch, leasesByKey, state.lease)
}
