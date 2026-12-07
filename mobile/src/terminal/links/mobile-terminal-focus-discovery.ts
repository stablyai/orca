import {
  decodeHostStatusReply,
  directConnectionEpoch,
  readHostStatusReply
} from '../../query/host-status-query'
import type { HostStatusReply } from '../../transport/hosts/host-status-reply-schema'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import {
  acquireConnectedHostClient,
  DEADLINE_EXCEEDED,
  raceWithDeadline,
  type RpcClientPool
} from './mobile-terminal-focus-transport'
import type {
  MobileTerminalDirectHostCandidate,
  MobileTerminalRelayedHostCandidate
} from './mobile-terminal-link-target'
import type { PendingRelayRead } from './mobile-terminal-relay-discovery'

export {
  awaitPendingRelayReadsUntil,
  collectRelayedHostCandidates,
  consumeLateRelayRoutes,
  hostPlaceKey,
  type LateRelayState,
  type PendingRelayRead
} from './mobile-terminal-relay-discovery'
export {
  acquireNextPendingRoute,
  createLateRelayTracker,
  navigateTerminalPlaceWithLifetime,
  raceWithDynamicRpcBudget,
  type LateRelayTracker
} from './mobile-terminal-late-relay'
export {
  recordLiveStatusEvidence,
  verifyDirectConnectionRuntime,
  type LiveStatusEvidence
} from './mobile-terminal-direct-runtime'

export type ProbedDirectHostIdentity = {
  runtimeId: string | null
  installationId: string | null
  machineName: string | null
}

export type CollectedMobileHostCandidates = {
  directHosts: MobileTerminalDirectHostCandidate[]
  relayedHosts: MobileTerminalRelayedHostCandidate[]
  clientsByHostId: Map<string, RpcClient>
  /** Relay reads that failed (returned null) before discovery completed. */
  failedRelayReadCount?: number
  /** Relay reads still in flight past the initial discovery cutoff. */
  pendingRelayReads?: PendingRelayRead[]
}

/** Builds a direct host candidate using authoritative live status when connected and retained verified identities while idle. */
export function buildDirectHostCandidate(args: {
  hostId: string
  name?: string
  liveStatus?: HostStatusReply
  liveStatusEpoch?: string | null
  recorded?: {
    machineName?: string | null
    runtimeId?: string | null
    installationId?: string | null
  } | null
  recordedInstallationId?: string | null
  profile?: {
    lastKnownMachineName?: string
    lastKnownRuntimeId?: string
    lastKnownInstallationId?: string
  }
}): MobileTerminalDirectHostCandidate {
  const hasLiveStatus = args.liveStatus !== undefined
  const machineName = hasLiveStatus
    ? args.liveStatus?.machineName?.trim() || null
    : (args.recorded?.machineName ?? args.profile?.lastKnownMachineName ?? null)
  const fallbackInstallationId =
    args.recordedInstallationId?.trim() ||
    args.recorded?.installationId?.trim() ||
    args.profile?.lastKnownInstallationId?.trim() ||
    null
  return {
    hostId: args.hostId,
    name: args.name || machineName || args.hostId,
    machineName,
    runtimeId: hasLiveStatus
      ? args.liveStatus?.runtimeId?.trim() || null
      : (args.recorded?.runtimeId ?? args.profile?.lastKnownRuntimeId ?? null),
    installationId: hasLiveStatus
      ? args.liveStatus?.hostDescriptor?.installationId?.trim() || fallbackInstallationId
      : fallbackInstallationId,
    hasLiveStatus,
    ...(hasLiveStatus && args.liveStatusEpoch !== undefined
      ? { liveStatusEpoch: args.liveStatusEpoch }
      : {})
  }
}

/** Reads a connected direct host's live identity within `deadline` so offline/renamed pairings can be matched. */
export async function probeDirectHostIdentity(
  _hostId: string,
  client: RpcClient,
  deadline: number,
  onStatus?: (status: HostStatusReply) => void
): Promise<ProbedDirectHostIdentity | null> {
  const remainingMs = deadline - Date.now()
  if (remainingMs <= 0 || client.getState() !== 'connected') {
    return null
  }
  const epochBefore = directConnectionEpoch(client)
  try {
    const reply = await raceWithDeadline(
      readHostStatusReply(client, {
        timeoutMs: Math.min(4_000, remainingMs),
        failWhenDisconnected: true
      }),
      deadline
    )
    if (
      reply === DEADLINE_EXCEEDED ||
      Date.now() >= deadline ||
      directConnectionEpoch(client) !== epochBefore
    ) {
      return null
    }
    const status = decodeHostStatusReply(reply)?.status
    if (!status) {
      return null
    }
    onStatus?.(status)
    return {
      runtimeId: status.runtimeId?.trim() || null,
      installationId: status.hostDescriptor?.installationId?.trim() || null,
      machineName: status.machineName?.trim() || null
    }
  } catch {
    return null
  }
}

/** Probes direct host identity and records status only when the connection epoch and request remain current. */
export function probeAndRecordDirectHostIdentity(
  hostId: string,
  client: RpcClient,
  deadline: number,
  isCurrent: () => boolean,
  recordStatus: (hostId: string, status: HostStatusReply) => void
): Promise<ProbedDirectHostIdentity | null> {
  const epochBefore = directConnectionEpoch(client)
  return probeDirectHostIdentity(hostId, client, deadline, (status) => {
    if (directConnectionEpoch(client) === epochBefore && isCurrent() && Date.now() < deadline) {
      recordStatus(hostId, status)
    }
  })
}

export function hasFreshLiveStatusEpoch(
  host: MobileTerminalDirectHostCandidate,
  clientsByHostId: ReadonlyMap<string, RpcClient>,
  rpcClients?: Pick<RpcClientPool, 'getAllClients'>
): boolean {
  if (host.hasLiveStatus !== true) {
    return false
  }
  const liveClient =
    rpcClients?.getAllClients().find((entry) => entry.hostId === host.hostId)?.client ??
    clientsByHostId.get(host.hostId)
  if (!liveClient || liveClient.getState() !== 'connected') {
    return host.liveStatusEpoch === undefined && liveClient === undefined
  }
  if (host.liveStatusEpoch === undefined) {
    return true
  }
  return directConnectionEpoch(liveClient) === host.liveStatusEpoch
}

/** Demotes direct host snapshots whose connection epoch changed during collection so they are re-read before conflict checks. */
export function invalidateStaleDirectHostSnapshots(
  directHosts: readonly MobileTerminalDirectHostCandidate[],
  clientsByHostId: ReadonlyMap<string, RpcClient>,
  rpcClients?: Pick<RpcClientPool, 'getAllClients'>
): MobileTerminalDirectHostCandidate[] {
  return directHosts.map((host) => {
    if (host.hasLiveStatus !== true || hasFreshLiveStatusEpoch(host, clientsByHostId, rpcClients)) {
      return host
    }
    const { liveStatusEpoch: _staleEpoch, ...rest } = host
    return { ...rest, hasLiveStatus: false }
  })
}

export function needsIdentityDiscovery(
  host: MobileTerminalDirectHostCandidate,
  clientsByHostId: ReadonlyMap<string, RpcClient>,
  rpcClients?: Pick<RpcClientPool, 'getAllClients'>
): boolean {
  if (host.hasLiveStatus === true) {
    return !hasFreshLiveStatusEpoch(host, clientsByHostId, rpcClients)
  }
  if (host.hasLiveStatus === false) {
    return true
  }
  const liveClient =
    rpcClients?.getAllClients().find((entry) => entry.hostId === host.hostId)?.client ??
    clientsByHostId.get(host.hostId)
  const connected = liveClient?.getState() === 'connected'
  return !(connected && Boolean(host.runtimeId || host.installationId))
}

export async function discoverUnprobedDirectHostIdentities(args: {
  directHosts: readonly MobileTerminalDirectHostCandidate[]
  clientsByHostId: ReadonlyMap<string, RpcClient>
  rpcClients: RpcClientPool
  isCurrent: () => boolean
  deadline: number
  probeHostIdentity: (
    hostId: string,
    client: RpcClient,
    deadline: number
  ) => Promise<ProbedDirectHostIdentity | null>
}): Promise<{
  directHosts: MobileTerminalDirectHostCandidate[]
  clientsByHostId: Map<string, RpcClient>
  acquiredProbes: Map<string, { client: RpcClient; release: () => void }>
}> {
  const nextClients = new Map(args.clientsByHostId)
  const acquiredProbes = new Map<string, { client: RpcClient; release: () => void }>()
  const unprobed = args.directHosts.filter((host) =>
    needsIdentityDiscovery(host, args.clientsByHostId, args.rpcClients)
  )
  const remainingMs = args.deadline - Date.now()
  if (unprobed.length === 0 || !args.isCurrent() || remainingMs <= 0) {
    return { directHosts: [...args.directHosts], clientsByHostId: nextClients, acquiredProbes }
  }
  // Reserve part of the shared deadline for navigation/RPC after discovery completes.
  const probeDeadline = Math.min(
    args.deadline,
    Date.now() + Math.max(1, Math.floor(remainingMs * 0.6))
  )
  const probedByHostId = new Map<
    string,
    ProbedDirectHostIdentity & { liveStatusEpoch: string | null }
  >()
  await Promise.all(
    unprobed.map(async (host) => {
      const existing =
        args.rpcClients.getAllClients().find((entry) => entry.hostId === host.hostId)?.client ??
        nextClients.get(host.hostId)
      const acquired = await acquireConnectedHostClient(
        args.rpcClients,
        host.hostId,
        () => args.isCurrent() && Date.now() < probeDeadline,
        probeDeadline,
        existing
      )
      if (!acquired) {
        return
      }
      try {
        const epochBefore = directConnectionEpoch(acquired.client)
        const identity = await args.probeHostIdentity(host.hostId, acquired.client, probeDeadline)
        const epochAfter = directConnectionEpoch(acquired.client)
        if (
          !identity ||
          epochBefore !== epochAfter ||
          !args.isCurrent() ||
          Date.now() >= args.deadline
        ) {
          acquired.release()
          return
        }
        probedByHostId.set(host.hostId, { ...identity, liveStatusEpoch: epochAfter })
        acquiredProbes.set(host.hostId, acquired)
        nextClients.set(host.hostId, acquired.client)
      } catch {
        acquired.release()
      }
    })
  )
  const directHosts = args.directHosts.map((host) => {
    const probed = probedByHostId.get(host.hostId)
    if (!probed) {
      return host
    }
    return {
      ...host,
      runtimeId: probed.runtimeId,
      installationId: probed.installationId?.trim() || host.installationId || null,
      machineName: probed.machineName,
      hasLiveStatus: true,
      liveStatusEpoch: probed.liveStatusEpoch
    }
  })
  return { directHosts, clientsByHostId: nextClients, acquiredProbes }
}

export function releaseUnusedProbes(
  acquiredProbes: Map<string, { client: RpcClient; release: () => void }>,
  keepHostIds: ReadonlySet<string>
): void {
  for (const [hostId, probe] of acquiredProbes) {
    if (!keepHostIds.has(hostId)) {
      probe.release()
      acquiredProbes.delete(hostId)
    }
  }
}
