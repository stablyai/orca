import {
  DELEGATED_MOBILE_DEVICES_RUNTIME_CAPABILITY,
  DELEGATED_RUNTIME_DEVICES_RUNTIME_CAPABILITY,
  DELEGATED_RUNTIME_DEVICES_SSH_RUNTIME_CAPABILITY
} from '../../../shared/remote-runtime/pairing/delegated-mobile-device-contract'
import { WORKTREE_ROWS_CHANGED_EVENT_RUNTIME_CAPABILITY } from '../../../shared/remote-runtime/protocol/worktree-runtime-capabilities'
import type { ExecutionHostId } from '../../../shared/execution-host/execution-host'
import { describePairedServerHosts } from '../../../shared/remote-runtime/host-catalog/paired-server-hosts'
import { getManagedOrcadSshTargetId } from '../../../shared/execution-host/managed-orcad-execution-host'
import type {
  MobileRelayHost,
  MobileRelayHostRelay
} from '../../../shared/remote-runtime/relay/mobile-relay-hosts-contract'
import { lastVerifiedRuntimeStatus } from '../../../shared/remote-runtime/host-status/runtime-host-status'
import type { RuntimeStatus } from '../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type {
  MobileDesktopRelayHostListing,
  MobileDesktopRelayListing,
  MobileDesktopRelayHosts
} from './mobile-desktop-relay-hosts'

export type DescribedRelayHost = MobileRelayHost & {
  environmentId: string
  identity: Pick<MobileDesktopRelayHostListing, 'pairingRevision' | 'runtimeId'>
}

export async function describeRelayHosts(
  hosts: Pick<MobileDesktopRelayHosts, 'list'>,
  hostLabelOverrides: ReadonlyMap<ExecutionHostId, string> = new Map()
): Promise<DescribedRelayHost[]> {
  return describeRelayHostListing(await hosts.list(), hostLabelOverrides)
}

export function describeRelayHost(
  listing: MobileDesktopRelayListing,
  environmentId: string,
  hostLabelOverrides: ReadonlyMap<ExecutionHostId, string> = new Map()
): DescribedRelayHost | undefined {
  const environment = listing.environments.find((entry) => entry.id === environmentId)
  if (!environment) {
    return undefined
  }
  return describeRelayHostListing(
    { ...listing, environments: [environment] },
    hostLabelOverrides
  )[0]
}

export function describeRelayHostListing(
  listing: MobileDesktopRelayListing,
  hostLabelOverrides: ReadonlyMap<ExecutionHostId, string> = new Map()
): DescribedRelayHost[] {
  const identities = new Map(
    listing.environments.map((environment) => [environment.id, environment])
  )
  return describePairedServerHosts({ ...listing, hostLabelOverrides }).flatMap((host) => {
    const identity = identities.get(host.environmentId)
    if (!identity) {
      return []
    }
    const statusEntry = listing.statusByEnvironmentId.get(host.environmentId)
    const answer = lastVerifiedRuntimeStatus(statusEntry)
    // Only a currently verified status proves which process serves the store; an unverified
    // snapshot's runtimeId may belong to a restarted process (#71906).
    const liveRuntimeId = statusEntry?.status?.runtimeId
    return [
      {
        hostId: host.hostId,
        environmentId: host.environmentId,
        identity: { pairingRevision: identity.pairingRevision, runtimeId: identity.runtimeId },
        label: host.label,
        health: legacyRelayHostHealth(host.health),
        relay: relayVerdict(host.health, answer),
        ...(host.blockedReason ? { blockedReason: host.blockedReason } : {}),
        ...(host.vmState ? { vmState: host.vmState } : {}),
        ...(host.installationId ? { installationId: host.installationId } : {}),
        ...(liveRuntimeId ? { runtimeId: liveRuntimeId } : {}),
        ...(identity.stoppedOnDesktop ? { stoppedOnDesktop: true as const } : {}),
        ...(identity.unavailableOnDesktop ? { unavailableOnDesktop: true as const } : {}),
        ...(publishesRowChanges(answer) ? { rowChanges: true as const } : {}),
        ...(getManagedOrcadSshTargetId(identity) ? { managedOverSsh: true as const } : {}),
        ...(identity.sharedSshTargetId
          ? { ssh: sharedSshHostOf(identity.sharedSshTargetId, answer) }
          : {}),
        ...(identity.wslDistro
          ? { wsl: relayedWslHostOf(identity.wslDistro, answer, identity.idleOnDesktop) }
          : {})
      }
    ]
  })
}

// Only a known older host needs an update; an unanswered one is just not reachable yet.
function relayedWslHostOf(
  distro: string,
  answer: RuntimeStatus | null,
  idle: true | undefined
): MobileRelayHost['wsl'] {
  const outdated =
    answer !== null &&
    !(answer.capabilities ?? []).includes(DELEGATED_RUNTIME_DEVICES_RUNTIME_CAPABILITY)
  return {
    distro,
    ...(outdated ? { clientsNeedUpdate: true as const } : {}),
    ...(idle ? { idle } : {})
  }
}

function sharedSshHostOf(
  targetId: string,
  answer: RuntimeStatus | null
): NonNullable<MobileRelayHost['ssh']> {
  const outdated =
    answer !== null &&
    !(answer.capabilities ?? []).includes(DELEGATED_RUNTIME_DEVICES_SSH_RUNTIME_CAPABILITY)
  return { targetId, ...(outdated ? { clientsNeedUpdate: true as const } : {}) }
}

export function relayHostFence(identity: DescribedRelayHost['identity']): string {
  return `${identity.pairingRevision}\0${identity.runtimeId}`
}

/** Explicit wire projection so internal fields on DescribedRelayHost never ship to phones. */
export function toMobileRelayHost({
  hostId,
  label,
  health,
  relay,
  blockedReason,
  stoppedOnDesktop,
  unavailableOnDesktop,
  installationId,
  runtimeId,
  rowChanges,
  managedOverSsh,
  vmState,
  ssh,
  wsl
}: DescribedRelayHost): MobileRelayHost {
  return {
    hostId,
    label,
    health,
    relay,
    ...(blockedReason ? { blockedReason } : {}),
    ...(stoppedOnDesktop ? { stoppedOnDesktop } : {}),
    ...(unavailableOnDesktop ? { unavailableOnDesktop } : {}),
    ...(installationId ? { installationId } : {}),
    ...(runtimeId ? { runtimeId } : {}),
    ...(rowChanges ? { rowChanges } : {}),
    sleepAwareEmptyChats: true,
    ...(managedOverSsh ? { managedOverSsh } : {}),
    ...(vmState ? { vmState } : {}),
    ...(ssh ? { ssh } : {}),
    ...(wsl ? { wsl } : {})
  }
}

// Shipped phones only recognize the 6 legacy health arms and catch unknown arms as 'error'; carry VM states in `vmState`.
function legacyRelayHostHealth(
  health: MobileRelayHost['health']
): Exclude<MobileRelayHost['health'], 'provisioning' | 'suspended' | 'waking'> {
  if (health === 'suspended') {
    return 'disconnected'
  }
  if (health === 'waking' || health === 'provisioning') {
    return 'connecting'
  }
  return health
}

function publishesRowChanges(answer: RuntimeStatus | null): boolean {
  return (answer?.capabilities ?? []).includes(WORKTREE_ROWS_CHANGED_EVENT_RUNTIME_CAPABILITY)
}

function relayVerdict(
  health: MobileRelayHost['health'],
  answer: RuntimeStatus | null
): MobileRelayHostRelay {
  if (!answer) {
    return 'unavailable'
  }
  // Build capabilities remain valid offline; old servers still need an update.
  if (!(answer.capabilities ?? []).includes(DELEGATED_MOBILE_DEVICES_RUNTIME_CAPABILITY)) {
    return 'update-needed'
  }
  return health === 'available' ? 'ready' : 'unavailable'
}
