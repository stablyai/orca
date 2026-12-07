import { decodeHostStatusReply, readHostStatusReply } from '../../query/host-status-query'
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
  type PendingRelayRead
} from './mobile-terminal-relay-discovery'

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
  return {
    hostId: args.hostId,
    name: args.name || machineName || args.hostId,
    machineName,
    runtimeId: hasLiveStatus
      ? args.liveStatus?.runtimeId?.trim() || null
      : (args.recorded?.runtimeId ?? args.profile?.lastKnownRuntimeId ?? null),
    installationId: hasLiveStatus
      ? args.liveStatus?.hostDescriptor?.installationId?.trim() || null
      : (args.recordedInstallationId ??
        args.recorded?.installationId ??
        args.profile?.lastKnownInstallationId ??
        null),
    hasLiveStatus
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
  try {
    const reply = await raceWithDeadline(
      readHostStatusReply(client, {
        timeoutMs: Math.min(4_000, remainingMs),
        failWhenDisconnected: true
      }),
      deadline
    )
    if (reply === DEADLINE_EXCEEDED || Date.now() >= deadline) {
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

export function needsIdentityDiscovery(
  host: MobileTerminalDirectHostCandidate,
  clientsByHostId: ReadonlyMap<string, RpcClient>
): boolean {
  if (host.hasLiveStatus === true) {
    return false
  }
  if (host.hasLiveStatus === false) {
    return true
  }
  const connected = clientsByHostId.get(host.hostId)?.getState() === 'connected'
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
    needsIdentityDiscovery(host, args.clientsByHostId)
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
  const probedByHostId = new Map<string, ProbedDirectHostIdentity>()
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
        const identity = await args.probeHostIdentity(host.hostId, acquired.client, probeDeadline)
        if (!identity || !args.isCurrent() || Date.now() >= args.deadline) {
          acquired.release()
          return
        }
        probedByHostId.set(host.hostId, identity)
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
      installationId: probed.installationId,
      machineName: probed.machineName,
      hasLiveStatus: true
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
