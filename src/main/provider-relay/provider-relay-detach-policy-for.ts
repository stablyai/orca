import type { DaemonEndpointIdentity } from '../daemon/protocol/daemon-hello-protocol'
import type { ProviderRelayDetachPolicy } from '../daemon/protocol/daemon-provider-relay-protocol'
import type { ProviderRelayWorkMarkers } from './provider-relay-agent-markers'
import { providerRelayRoute } from './provider-relay-route'

/** The provider's open work at detach, keyed as its markers key it. */
export type ProviderRelayOpenWork = Record<string, string[][]>

/** A shared agent handed back: its daemon's idle stop, and the lines no app needs back. */
export type ProviderRelayHandBack = { idleStopMs: number; forgettable: readonly string[] }

/** What the daemon's idle stop counts for a relay, with the user's current idle stop. */
export function policyFor(
  markers: ProviderRelayWorkMarkers,
  open?: ProviderRelayOpenWork | null,
  /** A shared agent no chat here uses: its own idle stop, and the lines no app needs back. */
  handBack?: ProviderRelayHandBack
): ProviderRelayDetachPolicy {
  return {
    idleStopMs: handBack?.idleStopMs ?? providerRelayRoute()?.idleStopMs() ?? null,
    ...(handBack ? { forgettable: [...handBack.forgettable] } : {}),
    markers: [...markers.markers],
    ...(markers.requests ? { workRequests: [...markers.requests] } : {}),
    ...(markers.quiet ? { quiet: [...markers.quiet] } : {}),
    ...(markers.startApprovals ? { startApprovals: [...markers.startApprovals] } : {}),
    ...(open ? { open } : {})
  }
}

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
