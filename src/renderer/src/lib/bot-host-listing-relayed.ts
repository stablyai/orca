import { BOTS_MOBILE_RUNTIME_CAPABILITY } from '../../../shared/bot-runtime-capabilities'
import {
  parseExecutionHostId,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import { lastVerifiedRuntimeStatus } from '../../../shared/remote-runtime/host-status/runtime-host-status'
import { parseRelayedWslHostEnvironmentId } from '../../../shared/remote-runtime/relay/relayed-wsl-host-id'
import { isFollowableRelayedWslHost } from '../../../shared/remote-runtime/relay/relayed-wsl-hosts'
import type { RelayedWslHostView } from '../../../shared/remote-runtime/relay/relayed-wsl-host-view'
import {
  directlyPairedTwinEnvironmentIds,
  type RuntimeIdentityEnvironment
} from '../../../shared/remote-runtime/relay/relayed-wsl-host-twin'
import { runtimeHostConnectionStateForEntry } from '@/runtime/hosts/connections/runtime-host-connection-state'
import type { RuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-subscriptions'
import type { BotHostListing, BotHostState } from './bot-catalog-snapshot'

export function listRelayedWslBotHosts(
  input: {
    runtimeEnvironmentCatalogHydrated?: boolean
    runtimeStatusByEnvironmentId: RuntimeStatuses
    relayedWslHosts?: readonly RelayedWslHostView[]
    answeredRelayedMachines?: ReadonlySet<string>
  },
  pairedMachineIds: ReadonlySet<string>,
  previous: {
    state: (hostId: ExecutionHostId) => BotHostState | null
    keptHostIds?: readonly ExecutionHostId[]
  },
  hosts: BotHostListing['hosts'][number][],
  updateNeeded: ExecutionHostId[],
  directlyListedEnvironments: readonly RuntimeIdentityEnvironment[]
): void {
  const relayedById = new Map(
    (input.relayedWslHosts ?? []).map((host) => [host.environmentId, host])
  )
  const onDirectPairing = (
    relayed: Pick<RelayedWslHostView, 'environmentId' | 'runtimeId'>
  ): boolean =>
    directlyPairedTwinEnvironmentIds(relayed, {
      environments: directlyListedEnvironments,
      statuses: input.runtimeStatusByEnvironmentId
    }).length > 0
  const listed = new Set<ExecutionHostId>()
  for (const host of input.relayedWslHosts ?? []) {
    if (
      input.runtimeEnvironmentCatalogHydrated &&
      !pairedMachineIds.has(host.pairedEnvironmentId)
    ) {
      continue
    }
    // The direct pairing lists this computer already: its bots read once, from that route.
    if (onDirectPairing(host)) {
      continue
    }
    const hostId = toRuntimeExecutionHostId(host.environmentId)
    listed.add(hostId)
    if (host.needsUpdate || host.relay === 'update-needed') {
      updateNeeded.push(hostId)
      continue
    }
    const machine = runtimeHostConnectionStateForEntry(
      input.runtimeStatusByEnvironmentId?.get(host.pairedEnvironmentId)
    )
    // A stopped or idle-stopped host is never read: a read would start it with no one asking (E9).
    const reachable =
      isFollowableRelayedWslHost(host) &&
      (machine === 'connected' || machine === 'workspace-window-closed')
    const status = reachable
      ? lastVerifiedRuntimeStatus(input.runtimeStatusByEnvironmentId?.get(host.environmentId))
      : null
    if (status?.capabilities?.includes(BOTS_MOBILE_RUNTIME_CAPABILITY)) {
      hosts.push({ hostId, state: 'live' })
    } else if (status) {
      updateNeeded.push(hostId)
    } else if (previous.state(hostId) !== null || host.idle || host.stopped) {
      // Asleep or stopped on its machine: listed even if never seen, so Settings says why and
      // offers its Wake rather than hiding the host.
      hosts.push({ hostId, state: 'offline' })
    }
  }
  for (const hostId of previous.keptHostIds ?? []) {
    if (listed.has(hostId)) {
      continue
    }
    const parsed = parseExecutionHostId(hostId)
    if (parsed?.kind !== 'runtime') {
      continue
    }
    const target = parseRelayedWslHostEnvironmentId(parsed.environmentId)
    if (!target) {
      continue
    }
    if (
      onDirectPairing(
        relayedById.get(parsed.environmentId) ?? { environmentId: parsed.environmentId }
      )
    ) {
      continue
    }
    if (
      (!input.runtimeEnvironmentCatalogHydrated ||
        pairedMachineIds.has(target.pairedEnvironmentId)) &&
      !input.answeredRelayedMachines?.has(target.pairedEnvironmentId) &&
      previous.state(hostId) !== null
    ) {
      hosts.push({ hostId, state: 'offline' })
    }
  }
}

export function relayedWslHostPairing(
  hostId: ExecutionHostId,
  machines: ReadonlyMap<string, string>,
  listedRelayed: ReadonlySet<ExecutionHostId>,
  answeredMachines?: ReadonlySet<string>
): string | undefined {
  const parsed = parseExecutionHostId(hostId)
  const target =
    parsed?.kind === 'runtime' ? parseRelayedWslHostEnvironmentId(parsed.environmentId) : null
  if (
    !target ||
    (answeredMachines?.has(target.pairedEnvironmentId) && !listedRelayed.has(hostId))
  ) {
    return undefined
  }
  const machine = machines.get(target.pairedEnvironmentId)
  return machine === undefined ? undefined : `relayed|${machine}`
}

export function hostInvalidatedByRepair(
  hostId: ExecutionHostId,
  repairedMachines: ReadonlySet<string>
): boolean {
  const parsed = repairedMachines.size > 0 ? parseExecutionHostId(hostId) : null
  if (parsed?.kind !== 'runtime') {
    return false
  }
  const relayed = parseRelayedWslHostEnvironmentId(parsed.environmentId)
  return repairedMachines.has(relayed ? relayed.pairedEnvironmentId : parsed.environmentId)
}
