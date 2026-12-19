/** A host's tier for using coordinator accounts through the gateway. */
export type WorkerAccountTrustTier = 'owner' | 'restricted' | 'none'

/** Keyed by the pairing too: trust given under one pairing never carries to a re-pair. */
type TrustLookup = (environmentId: string, peerFingerprint: string) => WorkerAccountTrustTier

// Until the host registry installs its lookup, every paired host is `none`: nothing is handed out.
let lookup: TrustLookup = () => 'none'

/** The host registry (placement) installs its trust lookup here; null restores the default. */
export function installWorkerAccountTrust(next: TrustLookup | null): void {
  lookup = next ?? (() => 'none')
}

export function hostMaySwitchGatewayAccounts(
  environmentId: string,
  peerFingerprint: string
): boolean {
  return lookup(environmentId, peerFingerprint) === 'owner'
}

// The tiers whose agents may run on this coordinator's accounts through its gateway; anything else,
// an unknown tier included, may not.
const GATEWAY_TIERS: ReadonlySet<string> = new Set<WorkerAccountTrustTier>(['owner', 'restricted'])

export function hostMayUseCoordinatorAccounts(
  environmentId: string,
  peerFingerprint: string
): boolean {
  return GATEWAY_TIERS.has(lookup(environmentId, peerFingerprint))
}

/** Whether a host still takes part (not left, not lost), checked on every gateway request. */
type HostLiveness = (environmentId: string) => boolean

// Until the lease monitor installs its own, a paired host counts as present.
let hostLive: HostLiveness = () => true

export function installHostLiveness(next: HostLiveness | null): void {
  hostLive = next ?? (() => true)
}

/** Whether a host is still paired under this fingerprint (not unjoined, not paired again since). */
type HostPairing = (environmentId: string, peerFingerprint: string) => boolean

// Until the pairing store installs its own, nothing counts as paired: job tokens stay unusable.
let pairedAs: HostPairing = () => false

export function installHostPairing(next: HostPairing | null): void {
  pairedAs = next ?? (() => false)
}

/** Presence and the same pairing, without account trust: for what uses none of the coordinator's
 *  accounts (a command job's fetches). */
export function hostIsPresentAs(environmentId: string, peerFingerprint: string): boolean {
  return hostLive(environmentId) && pairedAs(environmentId, peerFingerprint)
}

/** Trust and presence together: an unjoined, left or lost host stops getting answers at once. */
export function hostMayUseGatewayNow(environmentId: string, peerFingerprint: string): boolean {
  return (
    hostIsPresentAs(environmentId, peerFingerprint) &&
    hostMayUseCoordinatorAccounts(environmentId, peerFingerprint)
  )
}
