import { directConnectionEpoch } from '../../query/host-status-query'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { ProbedDirectHostIdentity } from './mobile-terminal-focus-discovery'
import { bareRuntimeSelector } from './mobile-terminal-host-matching'
import type { MobileTerminalDirectHostCandidate } from './mobile-terminal-link-target'

export type LiveStatusEvidence = {
  client: RpcClient | null
  epoch: string | null
}

/** Captures which direct hosts have live status tied to a connected client's current epoch. */
export function recordLiveStatusEvidence(
  target: Map<string, LiveStatusEvidence>,
  directHosts: readonly MobileTerminalDirectHostCandidate[],
  clientsByHostId: ReadonlyMap<string, RpcClient>
): void {
  for (const host of directHosts) {
    if (host.hasLiveStatus !== true) {
      target.delete(host.hostId)
      continue
    }
    const client = clientsByHostId.get(host.hostId) ?? null
    if (host.liveStatusEpoch !== undefined) {
      if (host.liveStatusEpoch !== null) {
        target.set(host.hostId, { client, epoch: host.liveStatusEpoch })
      } else if (client?.getState() === 'connected' && directConnectionEpoch(client) === null) {
        target.set(host.hostId, { client, epoch: null })
      } else {
        target.delete(host.hostId)
      }
      continue
    }
    if (client?.getState() === 'connected') {
      target.set(host.hostId, { client, epoch: directConnectionEpoch(client) })
    } else {
      target.delete(host.hostId)
    }
  }
}

function hasMatchingLiveEpoch(
  evidence: LiveStatusEvidence | undefined,
  client: RpcClient
): boolean {
  if (!evidence) {
    return false
  }
  const currentEpoch = directConnectionEpoch(client)
  if (evidence.epoch !== null || currentEpoch !== null) {
    return evidence.epoch !== null && evidence.epoch === currentEpoch
  }
  return evidence.client === client
}

/** Verifies `targetRuntimeId` against the acquired direct connection's current epoch, probing when unverified. */
export async function verifyDirectConnectionRuntime(args: {
  hostId: string
  client: RpcClient
  targetRuntimeId: string
  directHosts: readonly MobileTerminalDirectHostCandidate[]
  clientsByHostId: Map<string, RpcClient>
  liveEvidenceByHostId: Map<string, LiveStatusEvidence>
  routeRpcDeadline: number
  probeHostIdentity: (
    hostId: string,
    client: RpcClient,
    deadline: number
  ) => Promise<ProbedDirectHostIdentity | null>
}): Promise<{ matched: boolean; directHosts: MobileTerminalDirectHostCandidate[] }> {
  const candidate = args.directHosts.find((host) => host.hostId === args.hostId)
  let nextDirectHosts = [...args.directHosts]
  let liveRuntimeId: string | null
  if (
    candidate?.hasLiveStatus === true &&
    hasMatchingLiveEpoch(args.liveEvidenceByHostId.get(args.hostId), args.client)
  ) {
    liveRuntimeId = candidate.runtimeId ?? null
  } else {
    const epochBefore = directConnectionEpoch(args.client)
    const probed = await args.probeHostIdentity(args.hostId, args.client, args.routeRpcDeadline)
    const epochAfter = directConnectionEpoch(args.client)
    const epochStable = epochBefore === epochAfter
    liveRuntimeId = epochStable ? (probed?.runtimeId ?? null) : null
    if (probed && epochStable && candidate) {
      nextDirectHosts = nextDirectHosts.map((host) =>
        host.hostId === args.hostId
          ? {
              ...host,
              runtimeId: probed.runtimeId,
              installationId: probed.installationId?.trim() || host.installationId || null,
              machineName: probed.machineName,
              hasLiveStatus: true,
              liveStatusEpoch: epochAfter
            }
          : host
      )
      args.clientsByHostId.set(args.hostId, args.client)
      args.liveEvidenceByHostId.set(args.hostId, { client: args.client, epoch: epochAfter })
    }
  }
  return {
    matched:
      liveRuntimeId !== null &&
      bareRuntimeSelector(liveRuntimeId) === bareRuntimeSelector(args.targetRuntimeId),
    directHosts: nextDirectHosts
  }
}
