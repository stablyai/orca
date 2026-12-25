import type { DaemonEndpointIdentity } from '../daemon/protocol/daemon-hello-protocol'
import type { ProviderRelayDetachPolicy } from '../daemon/protocol/daemon-provider-relay-protocol'

/**
 * Drops start-only marker groups (markers with `effect: 'start'` and no `'end'`/`'roster'` marker)
 * from `markers` and `open` for daemons without `providerRelayUnendableCap` (pre-v74), which would
 * otherwise hold them busy forever instead of bounding them by the detached cap; markerless groups
 * (e.g. Droid's `unknown`) stay untouched.
 */
export function policyForDaemon(
  policy: ProviderRelayDetachPolicy,
  identity: Pick<DaemonEndpointIdentity, 'providerRelayUnendableCap'> | null | undefined
): ProviderRelayDetachPolicy {
  if (identity?.providerRelayUnendableCap === true) {
    return policy
  }
  const endable = new Set<string>()
  const startGroups = new Set<string>()
  for (const marker of policy.markers) {
    if (marker.effect === 'start') {
      startGroups.add(marker.group)
    } else {
      endable.add(marker.group)
    }
  }
  const startOnly = new Set<string>()
  for (const group of startGroups) {
    if (!endable.has(group)) {
      startOnly.add(group)
    }
  }
  if (startOnly.size === 0) {
    return policy
  }
  const markers = policy.markers.filter((marker) => !startOnly.has(marker.group))
  if (!policy.open || !Object.keys(policy.open).some((group) => startOnly.has(group))) {
    return { ...policy, markers }
  }
  const open = Object.fromEntries(
    Object.entries(policy.open).filter(([group]) => !startOnly.has(group))
  )
  return { ...policy, markers, open }
}
