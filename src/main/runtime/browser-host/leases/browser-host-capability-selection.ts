import type { BrowserHostLease, BrowserHostLeaseState } from './browser-host-lease-records'

export const BROWSER_HOST_WEBVIEW_CAPABILITY = 'webview'

type BrowserHostCapabilityLease = Readonly<{
  browserHostClientId: string
  hostCapabilities: readonly string[]
  teammate?: true
}>
type BrowserHostLeaseStateView<T extends BrowserHostCapabilityLease> = Readonly<{ lease: T }>

/** Names every capable host so a caller that must pick one can choose among them. */
export class BrowserHostAmbiguousError extends Error {
  constructor(readonly browserHostClientIds: readonly string[]) {
    super('browser_host_ambiguous')
  }
}

export function selectBrowserHostLease<T extends BrowserHostCapabilityLease>(
  leasesByClientId: ReadonlyMap<string, BrowserHostLeaseStateView<T>>,
  browserHostClientId?: string,
  requiredCapabilities: readonly string[] = [],
  /** Leases of the caller's own device alone, a teammate's computer among them. */
  options: { ownDevice?: boolean } = {}
): T {
  if (browserHostClientId) {
    const exact = leasesByClientId.get(browserHostClientId)
    if (!exact) {
      throw new Error('browser_host_unavailable')
    }
    if (!hasCapabilities(exact.lease, requiredCapabilities)) {
      throw new Error('browser_host_capability_unavailable')
    }
    return exact.lease
  }
  // A host no caller named is never a teammate's computer, but for that computer's own device.
  const capable = [...leasesByClientId.values()]
    .map((state) => state.lease)
    .filter(
      (lease) =>
        (options.ownDevice === true || !lease.teammate) &&
        hasCapabilities(lease, requiredCapabilities)
    )
  if (capable.length > 1) {
    throw new BrowserHostAmbiguousError(capable.map((lease) => lease.browserHostClientId))
  }
  const selected = capable[0]
  if (!selected) {
    throw new Error('browser_host_unavailable')
  }
  return selected
}

function hasCapabilities(
  lease: BrowserHostCapabilityLease,
  requiredCapabilities: readonly string[]
): boolean {
  return requiredCapabilities.every((capability) => lease.hostCapabilities.includes(capability))
}

export function selectActiveBrowserHostLease(
  leasesByClientId: ReadonlyMap<string, BrowserHostLeaseState>,
  browserHostClientId?: string,
  requiredCapabilities: readonly string[] = [],
  /** The one computer that paired device hosts on, as a page it opens for itself is placed. */
  options: { ofDevice?: string } = {}
): BrowserHostLease {
  const { ofDevice } = options
  return selectBrowserHostLease(
    new Map(
      [...leasesByClientId].filter(
        ([, state]) =>
          state.status === 'active' &&
          (ofDevice === undefined || state.lease.pairedDeviceId === ofDevice)
      )
    ),
    browserHostClientId,
    requiredCapabilities,
    { ownDevice: ofDevice !== undefined }
  )
}
