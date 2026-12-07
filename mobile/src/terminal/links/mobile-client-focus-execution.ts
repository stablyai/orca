import type { TerminalClientFocusTarget } from '../../../../src/shared/terminal/client-focus/terminal-client-focus-protocol'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import {
  awaitPendingRelayReadsUntil,
  discoverUnprobedDirectHostIdentities,
  probeDirectHostIdentity,
  releaseUnusedProbes,
  type CollectedMobileHostCandidates,
  type PendingRelayRead,
  type ProbedDirectHostIdentity
} from './mobile-terminal-focus-discovery'
import {
  acquireConnectedHostClient,
  CLIENT_FOCUS_REQUEST_TIMEOUT_MS,
  computePendingRelayWaitDeadline,
  computeRouteConnectDeadline,
  computeRouteRpcDeadline,
  DEADLINE_EXCEEDED,
  isRelayedPlace,
  raceWithDeadline,
  resolvePaneKeyForFocusTarget,
  scopedClientForPlace,
  sortPlacesConnectedFirst,
  type RpcClientPool
} from './mobile-terminal-focus-transport'
import { bareRuntimeSelector } from './mobile-terminal-host-matching'
import {
  resolveMobileClientFocusMatch,
  type MobileClientFocusMatch,
  type MobileTerminalDirectHostCandidate,
  type MobileTerminalHostPlace
} from './mobile-terminal-link-target'

/** Handles incoming `terminalFocusRequested` under one shared deadline including discovery and connection. */
export async function executeMobileClientFocusRequest(args: {
  originHostId: string
  originClient: RpcClient
  target: TerminalClientFocusTarget
  rpcClients: RpcClientPool
  collectCandidates: (
    allClients: readonly { hostId: string; client: RpcClient }[],
    deadline?: number
  ) => Promise<CollectedMobileHostCandidates>
  probeHostIdentity?: (
    hostId: string,
    client: RpcClient,
    deadline: number
  ) => Promise<ProbedDirectHostIdentity | null>
  resolvePaneKey?: typeof resolvePaneKeyForFocusTarget
  requestTimeoutMs?: number
  navigateToPlace: (place: MobileTerminalHostPlace, worktreeId: string, paneKey?: string) => void
}): Promise<boolean> {
  const { originHostId, originClient, target, rpcClients, navigateToPlace } = args
  const totalDeadline = Date.now() + (args.requestTimeoutMs ?? CLIENT_FOCUS_REQUEST_TIMEOUT_MS)
  const probeIdentity = args.probeHostIdentity ?? probeDirectHostIdentity
  const acquiredProbes = new Map<string, { client: RpcClient; release: () => void }>()
  try {
    const hasRemoteSelector = Boolean(
      target.targetRuntimeId || target.environmentId || target.environmentName
    )
    let places: MobileTerminalHostPlace[]
    let directHosts: MobileTerminalDirectHostCandidate[] = []
    let clientsByHostId: Map<string, RpcClient>
    let matchedBy: Extract<MobileClientFocusMatch, { kind: 'targets' }>['matchedBy'] = 'origin'
    if (!hasRemoteSelector) {
      places = [{ hostId: originHostId }]
      clientsByHostId = new Map([[originHostId, originClient]])
    } else {
      const collected = await raceWithDeadline(
        args.collectCandidates(rpcClients.getAllClients(), totalDeadline),
        totalDeadline
      )
      if (collected === DEADLINE_EXCEEDED || Date.now() >= totalDeadline) {
        return false
      }
      directHosts = collected.directHosts
      let relayedHosts = [...collected.relayedHosts]
      let pendingRelayReads: PendingRelayRead[] = [...(collected.pendingRelayReads ?? [])]
      let failedRelayReadCount = collected.failedRelayReadCount ?? 0
      let didDiscoverDirect = false
      clientsByHostId = new Map(collected.clientsByHostId)
      const resolveFocus = () =>
        resolveMobileClientFocusMatch(originHostId, target, directHosts, relayedHosts)
      const needsDirectDiscovery = (res: MobileClientFocusMatch): boolean =>
        res.kind === 'missing' ||
        (Boolean(target.targetRuntimeId) && res.matchedBy !== 'targetRuntimeId')
      const runDirectDiscovery = async (): Promise<boolean> => {
        didDiscoverDirect = true
        const discovered = await discoverUnprobedDirectHostIdentities({
          directHosts,
          clientsByHostId,
          rpcClients,
          isCurrent: () => Date.now() < totalDeadline,
          deadline: totalDeadline,
          probeHostIdentity: probeIdentity
        })
        for (const [hostId, probe] of discovered.acquiredProbes) {
          acquiredProbes.set(hostId, probe)
        }
        directHosts = discovered.directHosts
        clientsByHostId = discovered.clientsByHostId
        return Date.now() < totalDeadline
      }
      let resolution = resolveFocus()
      if (needsDirectDiscovery(resolution) && Date.now() < totalDeadline) {
        if (!(await runDirectDiscovery())) {
          return false
        }
        resolution = resolveFocus()
      }
      if (
        pendingRelayReads.length > 0 &&
        (resolution.kind !== 'targets' ||
          resolution.isNameOnly ||
          (Boolean(target.targetRuntimeId) && resolution.matchedBy !== 'targetRuntimeId')) &&
        Date.now() < totalDeadline
      ) {
        const awaited = await awaitPendingRelayReadsUntil({
          pendingRelayReads,
          relayedHosts,
          failedRelayReadCount,
          deadline: computePendingRelayWaitDeadline(Date.now(), totalDeadline),
          isCurrent: () => Date.now() < totalDeadline,
          canStopWaiting: ({ relayedHosts: nextRelayed, pendingCount }) => {
            const next = resolveMobileClientFocusMatch(originHostId, target, directHosts, nextRelayed)
            if (next.kind !== 'targets') {
              return false
            }
            if (next.isNameOnly && pendingCount > 0) {
              return false
            }
            return !(target.targetRuntimeId && next.matchedBy !== 'targetRuntimeId' && pendingCount > 0)
          }
        })
        if (Date.now() >= totalDeadline) {
          return false
        }
        relayedHosts = awaited.relayedHosts
        pendingRelayReads = awaited.pendingRelayReads
        failedRelayReadCount = awaited.failedRelayReadCount
        resolution = resolveFocus()
      }
      if (!didDiscoverDirect && needsDirectDiscovery(resolution) && Date.now() < totalDeadline) {
        if (!(await runDirectDiscovery())) {
          return false
        }
        resolution = resolveFocus()
      }
      const relayViewIncomplete = pendingRelayReads.length > 0 || failedRelayReadCount > 0
      if (resolution.kind !== 'targets' || (resolution.isNameOnly && relayViewIncomplete)) {
        return false
      }
      matchedBy = resolution.matchedBy
      releaseUnusedProbes(acquiredProbes, new Set(resolution.places.map((place) => place.hostId)))
      places = sortPlacesConnectedFirst(resolution.places, clientsByHostId)
    }

    const resolvePane = args.resolvePaneKey ?? resolvePaneKeyForFocusTarget
    for (let index = 0; index < places.length; index++) {
      if (Date.now() >= totalDeadline) {
        break
      }
      const place = places[index]!
      const connectDeadline = computeRouteConnectDeadline({
        now: Date.now(),
        deadline: totalDeadline,
        remainingPlaces: places.slice(index)
      })
      const liveClient =
        rpcClients.getAllClients().find((entry) => entry.hostId === place.hostId)?.client ??
        clientsByHostId.get(place.hostId)
      const acquired = await acquireConnectedHostClient(
        rpcClients,
        place.hostId,
        () => Date.now() < totalDeadline,
        connectDeadline,
        liveClient
      )
      if (!acquired) {
        continue
      }
      try {
        if (Date.now() >= totalDeadline) {
          break
        }
        const routeRpcDeadline = computeRouteRpcDeadline({
          now: Date.now(),
          deadline: totalDeadline,
          remainingRouteCount: places.length - index
        })
        if (target.targetRuntimeId && !isRelayedPlace(place) && matchedBy !== 'targetRuntimeId') {
          const candidate = directHosts.find((host) => host.hostId === place.hostId)
          const liveRuntimeId = candidate?.hasLiveStatus
            ? (candidate.runtimeId ?? null)
            : ((await probeIdentity(place.hostId, acquired.client, routeRpcDeadline))?.runtimeId ??
              null)
          if (Date.now() >= totalDeadline) {
            break
          }
          if (
            liveRuntimeId !== null &&
            bareRuntimeSelector(liveRuntimeId) !== bareRuntimeSelector(target.targetRuntimeId)
          ) {
            continue
          }
        }
        const scopedClient = scopedClientForPlace(acquired.client, place)
        const paneKey = await raceWithDeadline(
          resolvePane(scopedClient, target, routeRpcDeadline, {
            requireInventoryCheck: isRelayedPlace(place)
          }),
          routeRpcDeadline
        )
        if (Date.now() >= totalDeadline) {
          break
        }
        if (paneKey === DEADLINE_EXCEEDED || !paneKey) {
          continue
        }
        navigateToPlace(place, target.worktreeId, paneKey)
        return true
      } finally {
        acquired.release()
      }
    }
    return false
  } finally {
    for (const probe of acquiredProbes.values()) {
      probe.release()
    }
  }
}
