import type { TerminalClientFocusTarget } from '../../../../src/shared/terminal/client-focus/terminal-client-focus-protocol'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import {
  awaitPendingRelayReadsUntil,
  consumeLateRelayRoutes,
  discoverUnprobedDirectHostIdentities,
  hostPlaceKey,
  probeDirectHostIdentity,
  recordLiveStatusEvidence,
  releaseUnusedProbes,
  verifyDirectConnectionRuntime,
  type CollectedMobileHostCandidates,
  type LateRelayState,
  type LiveStatusEvidence,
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
import {
  resolveMobileClientFocusMatch,
  type MobileClientFocusMatch,
  type MobileTerminalDirectHostCandidate,
  type MobileTerminalHostPlace,
  type MobileTerminalRelayedHostCandidate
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
  navigateToPlace: (
    place: MobileTerminalHostPlace,
    worktreeId: string,
    paneKey?: string
  ) => void | boolean | Promise<void | boolean>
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
    const relayState: LateRelayState = {
      relayedHosts: [],
      pendingRelayReads: [],
      failedRelayReadCount: 0
    }
    let clientsByHostId: Map<string, RpcClient>
    const liveEvidenceByHostId = new Map<string, LiveStatusEvidence>()
    let resolveFocus:
      | ((nextRelayed?: readonly MobileTerminalRelayedHostCandidate[]) => MobileClientFocusMatch)
      | null = null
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
      relayState.relayedHosts = [...collected.relayedHosts]
      relayState.pendingRelayReads = [...(collected.pendingRelayReads ?? [])]
      relayState.failedRelayReadCount = collected.failedRelayReadCount ?? 0
      let didDiscoverDirect = false
      clientsByHostId = new Map(collected.clientsByHostId)
      recordLiveStatusEvidence(liveEvidenceByHostId, directHosts, clientsByHostId)
      resolveFocus = (nextRelayed = relayState.relayedHosts) =>
        resolveMobileClientFocusMatch(originHostId, target, directHosts, nextRelayed)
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
        recordLiveStatusEvidence(liveEvidenceByHostId, directHosts, clientsByHostId)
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
        relayState.pendingRelayReads.length > 0 &&
        (resolution.kind !== 'targets' ||
          resolution.isNameOnly ||
          (Boolean(target.targetRuntimeId) && resolution.matchedBy !== 'targetRuntimeId')) &&
        Date.now() < totalDeadline
      ) {
        const awaited = await awaitPendingRelayReadsUntil({
          ...relayState,
          deadline: computePendingRelayWaitDeadline(Date.now(), totalDeadline),
          isCurrent: () => Date.now() < totalDeadline,
          canStopWaiting: ({ relayedHosts: nextRelayed, pendingCount }) => {
            const next = resolveMobileClientFocusMatch(
              originHostId,
              target,
              directHosts,
              nextRelayed
            )
            if (next.kind !== 'targets') {
              return false
            }
            if (next.isNameOnly && pendingCount > 0) {
              return false
            }
            return !(
              target.targetRuntimeId &&
              next.matchedBy !== 'targetRuntimeId' &&
              pendingCount > 0
            )
          }
        })
        if (Date.now() >= totalDeadline) {
          return false
        }
        Object.assign(relayState, awaited)
        resolution = resolveFocus()
      }
      if (!didDiscoverDirect && needsDirectDiscovery(resolution) && Date.now() < totalDeadline) {
        if (!(await runDirectDiscovery())) {
          return false
        }
        resolution = resolveFocus()
      }
      const relayViewIncomplete =
        relayState.pendingRelayReads.length > 0 || relayState.failedRelayReadCount > 0
      if (resolution.kind !== 'targets' || (resolution.isNameOnly && relayViewIncomplete)) {
        return false
      }
      releaseUnusedProbes(acquiredProbes, new Set(resolution.places.map((place) => place.hostId)))
      places = sortPlacesConnectedFirst(resolution.places, clientsByHostId)
    }

    const resolvePane = args.resolvePaneKey ?? resolvePaneKeyForFocusTarget
    const pending = [...places]
    const seenPlaceKeys = new Set(pending.map(hostPlaceKey))
    for (;;) {
      if (Date.now() >= totalDeadline) {
        break
      }
      if (pending.length === 0) {
        if (relayState.pendingRelayReads.length === 0 || !resolveFocus) {
          break
        }
        const fresh = await consumeLateRelayRoutes({
          state: relayState,
          seenPlaceKeys,
          clientsByHostId,
          deadline: totalDeadline,
          isCurrent: () => Date.now() < totalDeadline,
          resolve: (nextRelayed) => resolveFocus!(nextRelayed),
          extractUsablePlaces: (res, { pendingCount, failedCount }) =>
            res.kind === 'targets' && !(res.isNameOnly && (pendingCount > 0 || failedCount > 0))
              ? res.places
              : null
        })
        if (Date.now() >= totalDeadline || fresh.length === 0) {
          break
        }
        pending.push(...fresh)
      }
      const place = pending.shift()!
      const connectDeadline = computeRouteConnectDeadline({
        now: Date.now(),
        deadline: totalDeadline,
        remainingPlaces: [place, ...pending]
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
          remainingRouteCount:
            pending.length + 1 + (relayState.pendingRelayReads.length > 0 ? 1 : 0)
        })
        if (target.targetRuntimeId && !isRelayedPlace(place)) {
          const verified = await verifyDirectConnectionRuntime({
            hostId: place.hostId,
            client: acquired.client,
            targetRuntimeId: target.targetRuntimeId,
            directHosts,
            clientsByHostId,
            liveEvidenceByHostId,
            routeRpcDeadline,
            probeHostIdentity: probeIdentity
          })
          directHosts = verified.directHosts
          if (Date.now() >= totalDeadline) {
            break
          }
          if (!verified.matched) {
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
        const navigationOutcome = await raceWithDeadline(
          Promise.resolve(navigateToPlace(place, target.worktreeId, paneKey)),
          totalDeadline
        )
        return navigationOutcome !== DEADLINE_EXCEEDED && navigationOutcome !== false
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
