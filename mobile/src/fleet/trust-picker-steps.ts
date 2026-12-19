import type { HostTrustTier } from '../../../src/shared/orchestration/hosts/host-registry-contract'

/** A tier picked for a host: Logins from coordinator (owner) is confirmed first, any other change
 *  is sent at once, the current tier is nothing. */
export function trustPicked(
  current: HostTrustTier,
  tier: HostTrustTier
): { confirm: boolean; send: HostTrustTier | null } {
  if (tier === current) {
    return { confirm: false, send: null }
  }
  return tier === 'owner' ? { confirm: true, send: null } : { confirm: false, send: tier }
}

/** The picker closes right after every pick (PickerModal); only its own sheet goes, so the confirm
 *  the pick just opened stays open. */
export function afterTrustPickerClose<S extends { kind: string }>(sheet: S | null): S | null {
  return sheet?.kind === 'trust' ? null : sheet
}
