import type { RelayDeviceBinding } from '../../../mobile-cloud-relay/pairing/relay-revoke-outbox'

export function sameRelayFamily(a: RelayDeviceBinding, b: RelayDeviceBinding): boolean {
  return a.relayHostId === b.relayHostId && a.ownerIdentityKey === b.ownerIdentityKey
}
