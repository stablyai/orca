import type { RuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-subscriptions'
import type { AppState } from '@/store/types'
import { toRuntimeExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { lastVerifiedRuntimeStatus } from '../../../../../shared/remote-runtime/host-status/runtime-host-status'
import { relayedWslDirectCopies } from '../../../../../shared/remote-runtime/relay/relayed-wsl-direct-copies'
import type { RelayedWslCopies } from '../../../../../shared/remote-runtime/relay/relayed-wsl-listed-copies'
import { relayedWslHostsSnapshot } from '../../../../../shared/remote-runtime/relay/relayed-wsl-hosts'

export type DirectHosts = RelayedWslCopies['directHostByRelayedHost']

const NO_DIRECT_HOSTS: DirectHosts = new Map()
let latest: { inputs: readonly unknown[]; hosts: DirectHosts } | null = null

/** Relayed WSL hosts whose workspaces the direct pairing lists. Stricter than the host fold: both
 *  routes must name the serving process, since a cloned distro shares its installation id. */
export function directHostByRelayedWslHost(
  state: Pick<AppState, 'runtimeEnvironments'>,
  statuses: RuntimeStatuses
): DirectHosts {
  const views = relayedWslHostsSnapshot()
  if (views.size === 0) {
    return NO_DIRECT_HOSTS
  }
  const inputs = [views, state.runtimeEnvironments, statuses]
  if (latest?.inputs.every((input, index) => input === inputs[index])) {
    return latest.hosts
  }
  const copies = relayedWslDirectCopies(
    [...views.values()],
    state.runtimeEnvironments ?? [],
    statuses
  )
  const next = new Map(
    [...copies]
      .filter(
        ([relayed, direct]) =>
          views.get(relayed)?.runtimeId &&
          lastVerifiedRuntimeStatus(statuses.get(direct))?.runtimeId
      )
      .map(([relayed, direct]) => [
        toRuntimeExecutionHostId(relayed),
        toRuntimeExecutionHostId(direct)
      ])
  )
  const previous = latest?.hosts
  const unchanged =
    previous?.size === next.size && [...next].every(([id, to]) => previous.get(id) === to)
  latest = { inputs, hosts: unchanged ? previous : next }
  return latest.hosts
}
