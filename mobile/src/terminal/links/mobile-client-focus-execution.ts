import type { TerminalClientFocusTarget } from '../../../../src/shared/terminal/client-focus/terminal-client-focus-protocol'
import type { HostStackNavigationOptions } from '../../navigation/host-stack-navigation'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import {
  acquireNextPendingRoute,
  awaitPendingRelayReadsUntil,
  createLateRelayTracker,
  discoverUnprobedDirectHostIdentities,
  hostPlaceKey,
  invalidateStaleDirectHostSnapshots,
  probeDirectHostIdentity,
  raceWithDynamicRpcBudget,
  recordLiveStatusEvidence,
  releaseUnusedProbes,
  verifyDirectConnectionRuntime,
  type CollectedMobileHostCandidates,
  type LateRelayState,
  type LateRelayTracker,
  type LiveStatusEvidence,
  type ProbedDirectHostIdentity
} from './mobile-terminal-focus-discovery'
import {
  CLIENT_FOCUS_REQUEST_TIMEOUT_MS,
  computePendingRelayWaitDeadline,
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
    paneKey?: string,
    options?: HostStackNavigationOptions
  ) => void | boolean | Promise<void | boolean>
}): Promise<boolean> {
  const { originHostId, originClient, target, rpcClients, navigateToPlace } = args
  const requestBudgetMs = args.requestTimeoutMs ?? CLIENT_FOCUS_REQUEST_TIMEOUT_MS
  const totalDeadline = Date.now() + requestBudgetMs
  const probeIdentity = args.probeHostIdentity ?? probeDirectHostIdentity
  const acquiredProbes = new Map<string, { client: RpcClient; release: () => void }>()
  let tracker: LateRelayTracker | null = null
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
      clientsByHostId = new Map(collected.clientsByHostId)
      directHosts = invalidateStaleDirectHostSnapshots(
        collected.directHosts,
        clientsByHostId,
        rpcClients
      )
      relayState.relayedHosts = [...collected.relayedHosts]
      relayState.pendingRelayReads = [...(collected.pendingRelayReads ?? [])]
      relayState.failedRelayReadCount = collected.failedRelayReadCount ?? 0
      let didDiscoverDirect = false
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
            const next = resolveFocus!(nextRelayed)
            return (
              next.kind === 'targets' &&
              !(next.isNameOnly && pendingCount > 0) &&
              !(target.targetRuntimeId && next.matchedBy !== 'targetRuntimeId' && pendingCount > 0)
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
    const yieldedPlaces = new Set<MobileTerminalHostPlace>()
    tracker =
      resolveFocus && relayState.pendingRelayReads.length > 0
        ? createLateRelayTracker({
            state: relayState,
            seenPlaceKeys,
            clientsByHostId,
            resolve: (nextRelayed) => resolveFocus!(nextRelayed),
            extractUsablePlaces: (res, { pendingCount, failedCount }) =>
              res.kind === 'targets' && !(res.isNameOnly && (pendingCount > 0 || failedCount > 0))
                ? res.places
                : null
          })
        : null

    for (;;) {
      if (Date.now() >= totalDeadline) {
        break
      }
      if (tracker) {
        pending.push(...tracker.drainFresh())
      }
      if (pending.length === 0) {
        if (!tracker || tracker.pendingCount() === 0) {
          break
        }
        const fresh = await tracker.waitForNextBatch({
          deadline: totalDeadline,
          requestBudgetMs,
          isCurrent: () => Date.now() < totalDeadline
        })
        if (Date.now() >= totalDeadline || fresh.length === 0) {
          break
        }
        pending.push(...fresh)
      }
      const { place, acquired } = await acquireNextPendingRoute({
        pending,
        yieldedPlaces,
        rpcClients,
        acquiredProbes,
        clientsByHostId,
        tracker,
        deadline: totalDeadline,
        isCurrent: () => Date.now() < totalDeadline
      })
      if (!acquired) {
        continue
      }
      try {
        if (Date.now() >= totalDeadline) {
          break
        }
        const paneKey = await raceWithDynamicRpcBudget({
          pending,
          tracker,
          rpcClients,
          acquiredProbes,
          clientsByHostId,
          deadline: totalDeadline,
          run: async (routeRpcDeadline) => {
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
              if (Date.now() >= totalDeadline || !verified.matched) {
                return undefined
              }
            }
            const scopedClient = scopedClientForPlace(acquired.client, place)
            return resolvePane(scopedClient, target, routeRpcDeadline, {
              requireInventoryCheck: isRelayedPlace(place)
            })
          }
        })
        if (Date.now() >= totalDeadline) {
          break
        }
        if (paneKey === DEADLINE_EXCEEDED || !paneKey) {
          continue
        }
        const navAbort = new AbortController()
        const navOptions: HostStackNavigationOptions = {
          deadline: totalDeadline,
          signal: navAbort.signal
        }
        const navigationOutcome = await raceWithDeadline(
          Promise.resolve(navigateToPlace(place, target.worktreeId, paneKey, navOptions)),
          totalDeadline
        )
        if (navigationOutcome === DEADLINE_EXCEEDED) {
          navAbort.abort()
        }
        return navigationOutcome !== DEADLINE_EXCEEDED && navigationOutcome !== false
      } finally {
        acquired.release()
      }
    }
    return false
  } finally {
    tracker?.dispose()
    for (const probe of acquiredProbes.values()) {
      probe.release()
    }
  }
}
