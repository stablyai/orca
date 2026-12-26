/** Pure helpers for legacy relay bridge Node major telemetry. COMPAT(legacy-relay-bridge): revisit 2027-01-15. */
import type { EventProps } from '../../../../shared/telemetry/telemetry-event-classification'
import { SSH_RUNTIME_HOST_NODE_MAJOR_VALUES } from '../../../../shared/telemetry/schemas/telemetry-ssh-runtime-event-schemas'
import type { LegacyRelayBridgedPane } from '../../../../shared/remote-runtime/relay/legacy-relay-bridge-contract'
import type { LegacyRelayEndpoint } from '../endpoints/legacy-relay-endpoints'

type HostNodeMajorBucket = NonNullable<
  EventProps<'ssh_host_server_legacy_relay_bridge'>['host_node_major']
>

export function hostNodeMajorBucket(
  major: number | null | undefined
): HostNodeMajorBucket | undefined {
  if (major === null || major === undefined || !Number.isInteger(major) || major < 18) {
    return undefined
  }
  if (major > 30) {
    return 'above_30'
  }
  const label = String(major)
  return SSH_RUNTIME_HOST_NODE_MAJOR_VALUES.find((value) => value === label)
}

/** Lowest known Node major among endpoints currently serving live bridged terminals. */
export function lowestServedNodeMajor(
  served: readonly LegacyRelayBridgedPane[],
  panes: ReadonlyMap<string, { endpoint: string | null }>,
  endpoints: ReadonlyMap<string, { endpoint: LegacyRelayEndpoint }>
): number | null {
  let lowest: number | null = null
  for (const pane of served) {
    if (pane.state !== 'live') {
      continue
    }
    const key = panes.get(pane.ptyId)?.endpoint
    const major = key ? endpoints.get(key)?.endpoint.nodeMajor : undefined
    if (major !== undefined && (lowest === null || major < lowest)) {
      lowest = major
    }
  }
  return lowest
}

/** Backfill a newly discovered major onto a reused client endpoint when both use the same runtime path. */
export function mergeEndpointNodeMajor(
  current: LegacyRelayEndpoint,
  discovered: LegacyRelayEndpoint
): LegacyRelayEndpoint {
  return current.nodeMajor === undefined &&
    discovered.nodeMajor !== undefined &&
    current.nodePath === discovered.nodePath
    ? { ...current, nodeMajor: discovered.nodeMajor }
    : current
}
