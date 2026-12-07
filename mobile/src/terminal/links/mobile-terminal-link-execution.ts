import type { PendingMobileTerminalLink } from '../../components/markdown/links/markdown-terminal-link-handler'
import { openMobileAgentMessageTerminal } from '../../session/tabs/mobile-agent-message-terminal'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import {
  awaitPendingRelayReadsUntil,
  consumeLateRelayRoutes,
  discoverUnprobedDirectHostIdentities,
  hostPlaceKey,
  probeDirectHostIdentity,
  releaseUnusedProbes,
  type CollectedMobileHostCandidates,
  type LateRelayState,
  type ProbedDirectHostIdentity
} from './mobile-terminal-focus-discovery'
import {
  acquireConnectedHostClient,
  computePendingRelayWaitDeadline,
  computeRouteConnectDeadline,
  computeRouteRpcDeadline,
  DEADLINE_EXCEEDED,
  raceWithDeadline,
  scopedClientForPlace,
  sortPlacesConnectedFirst,
  takeNextPendingPlace,
  TERMINAL_LINK_OPEN_TIMEOUT_MS,
  type RpcClientPool
} from './mobile-terminal-focus-transport'
import {
  resolveMobileTerminalEnvironmentMatch,
  resolveOriginScopedMobileTerminalTargets,
  type MobileTerminalHostPlace,
  type MobileTerminalRelayedHostCandidate,
  type MobileTerminalTargetMatch
} from './mobile-terminal-link-target'

export type MobileTerminalLinkExecutionResult =
  | { kind: 'navigated' }
  | { kind: 'stale' }
  | { kind: 'ambiguous'; environment: string }
  | { kind: 'missing'; environment: string }
  | { kind: 'unavailable' }

/** Opens a tapped `terminal:` link, resolving origin-scoped targets before relay discovery and reserving time for alternates. */
export async function executeMobileTerminalLink(args: {
  link: PendingMobileTerminalLink
  isCurrent: () => boolean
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
  openTerminal?: typeof openMobileAgentMessageTerminal
  openTimeoutMs?: number
  navigateToPlace: (
    place: MobileTerminalHostPlace,
    worktreeId: string,
    paneKey?: string
  ) => void | boolean | Promise<void | boolean>
}): Promise<MobileTerminalLinkExecutionResult> {
  const { link, isCurrent, rpcClients, navigateToPlace } = args
  const deadline = Date.now() + (args.openTimeoutMs ?? TERMINAL_LINK_OPEN_TIMEOUT_MS)
  const probeIdentity = args.probeHostIdentity ?? probeDirectHostIdentity
  const acquiredProbes = new Map<string, { client: RpcClient; release: () => void }>()
  try {
    const originTargets = resolveOriginScopedMobileTerminalTargets(link.reference, link.origin)
    let targets: MobileTerminalHostPlace[]
    let clientsByHostId: Map<string, RpcClient>
    const relayState: LateRelayState = {
      relayedHosts: [],
      pendingRelayReads: [],
      failedRelayReadCount: 0
    }
    let resolveLink:
      | ((nextRelayed?: readonly MobileTerminalRelayedHostCandidate[]) => MobileTerminalTargetMatch)
      | null = null
    if (originTargets) {
      targets = originTargets
      clientsByHostId = new Map(
        rpcClients.getAllClients().map((entry) => [entry.hostId, entry.client])
      )
    } else {
      const collected = await raceWithDeadline(
        args.collectCandidates(rpcClients.getAllClients(), deadline),
        deadline
      )
      if (!isCurrent()) {
        return { kind: 'stale' }
      }
      if (collected === DEADLINE_EXCEEDED || Date.now() >= deadline) {
        return { kind: 'unavailable' }
      }
      let directHosts = collected.directHosts
      relayState.relayedHosts = [...collected.relayedHosts]
      relayState.pendingRelayReads = [...(collected.pendingRelayReads ?? [])]
      relayState.failedRelayReadCount = collected.failedRelayReadCount ?? 0
      let didDiscoverDirect = false
      clientsByHostId = new Map(collected.clientsByHostId)
      resolveLink = (nextRelayed = relayState.relayedHosts) =>
        resolveMobileTerminalEnvironmentMatch(link.reference, link.origin, directHosts, nextRelayed)
      const runDirectDiscovery = async (): Promise<boolean> => {
        didDiscoverDirect = true
        const discovered = await discoverUnprobedDirectHostIdentities({
          directHosts,
          clientsByHostId,
          rpcClients,
          isCurrent,
          deadline,
          probeHostIdentity: probeIdentity
        })
        for (const [hostId, probe] of discovered.acquiredProbes) {
          acquiredProbes.set(hostId, probe)
        }
        directHosts = discovered.directHosts
        clientsByHostId = discovered.clientsByHostId
        return isCurrent() && Date.now() < deadline
      }
      let resolution = resolveLink()
      if (resolution.kind !== 'targets' && Date.now() < deadline) {
        if (!(await runDirectDiscovery())) {
          return isCurrent() ? { kind: 'unavailable' } : { kind: 'stale' }
        }
        resolution = resolveLink()
      }
      if (
        relayState.pendingRelayReads.length > 0 &&
        (resolution.kind !== 'targets' || resolution.isNameOnly) &&
        Date.now() < deadline
      ) {
        const awaited = await awaitPendingRelayReadsUntil({
          ...relayState,
          deadline: computePendingRelayWaitDeadline(Date.now(), deadline),
          isCurrent,
          canStopWaiting: ({ relayedHosts: nextRelayed, pendingCount }) => {
            const next = resolveLink!(nextRelayed)
            return next.kind === 'targets' && (!next.isNameOnly || pendingCount === 0)
          }
        })
        if (!isCurrent()) {
          return { kind: 'stale' }
        }
        if (Date.now() >= deadline) {
          return { kind: 'unavailable' }
        }
        Object.assign(relayState, awaited)
        resolution = resolveLink()
      }
      if (!didDiscoverDirect && resolution.kind !== 'targets' && Date.now() < deadline) {
        if (!(await runDirectDiscovery())) {
          return isCurrent() ? { kind: 'unavailable' } : { kind: 'stale' }
        }
        resolution = resolveLink()
      }
      const relayViewIncomplete =
        relayState.pendingRelayReads.length > 0 || relayState.failedRelayReadCount > 0
      if (resolution.kind !== 'targets') {
        if (resolution.kind === 'ambiguous') {
          return { kind: 'ambiguous', environment: link.reference.environment ?? '' }
        }
        return relayViewIncomplete
          ? { kind: 'unavailable' }
          : { kind: 'missing', environment: link.reference.environment ?? '' }
      }
      if (resolution.isNameOnly && relayViewIncomplete) {
        return { kind: 'unavailable' }
      }
      targets = resolution.targets
      releaseUnusedProbes(acquiredProbes, new Set(targets.map((place) => place.hostId)))
    }

    const openTerminal = args.openTerminal ?? openMobileAgentMessageTerminal
    const pending = sortPlacesConnectedFirst(targets, clientsByHostId)
    const seenPlaceKeys = new Set(pending.map(hostPlaceKey))
    const yieldedPlaces = new Set<MobileTerminalHostPlace>()

    for (;;) {
      if (!isCurrent()) {
        return { kind: 'stale' }
      }
      if (Date.now() >= deadline) {
        break
      }
      if (pending.length === 0) {
        if (relayState.pendingRelayReads.length === 0 || !resolveLink) {
          break
        }
        const fresh = await consumeLateRelayRoutes({
          state: relayState,
          seenPlaceKeys,
          clientsByHostId,
          deadline,
          isCurrent,
          resolve: (nextRelayed) => resolveLink!(nextRelayed),
          extractUsablePlaces: (res, { pendingCount, failedCount }) =>
            res.kind === 'targets' && !(res.isNameOnly && (pendingCount > 0 || failedCount > 0))
              ? res.targets
              : null
        })
        if (!isCurrent()) {
          return { kind: 'stale' }
        }
        if (Date.now() >= deadline || fresh.length === 0) {
          break
        }
        pending.push(...fresh)
      }
      const { place, liveClient } = takeNextPendingPlace(
        pending,
        rpcClients,
        acquiredProbes,
        clientsByHostId
      )
      const connectDeadline = computeRouteConnectDeadline({
        now: Date.now(),
        deadline,
        remainingPlaces: [place, ...pending]
      })
      const canYield = !yieldedPlaces.has(place)
      const alternateHostIds = canYield
        ? [
            ...new Set(
              pending.map((candidate) => candidate.hostId).filter((id) => id !== place.hostId)
            )
          ]
        : []
      let yieldedToAlternate = false
      const acquired = await acquireConnectedHostClient(
        rpcClients,
        place.hostId,
        isCurrent,
        connectDeadline,
        liveClient,
        alternateHostIds.length > 0
          ? {
              alternateHostIds,
              onYieldToAlternate: () => {
                yieldedToAlternate = true
              }
            }
          : undefined
      )
      if (!isCurrent()) {
        acquired?.release()
        return { kind: 'stale' }
      }
      if (!acquired) {
        if (yieldedToAlternate && canYield) {
          yieldedPlaces.add(place)
          pending.push(place)
        }
        continue
      }
      try {
        if (Date.now() >= deadline) {
          break
        }
        const routeRpcDeadline = computeRouteRpcDeadline({
          now: Date.now(),
          deadline,
          remainingRouteCount:
            pending.length + 1 + (relayState.pendingRelayReads.length > 0 ? 1 : 0)
        })
        const scopedClient = scopedClientForPlace(acquired.client, place)
        const opened = await raceWithDeadline(
          openTerminal(
            scopedClient,
            link.reference.handle,
            () => isCurrent() && Date.now() < routeRpcDeadline,
            routeRpcDeadline
          ),
          routeRpcDeadline
        )
        if (!isCurrent()) {
          return { kind: 'stale' }
        }
        if (Date.now() >= deadline) {
          break
        }
        if (opened === DEADLINE_EXCEEDED) {
          continue
        }
        if (!('failure' in opened)) {
          void navigateToPlace(place, opened.worktreeId, opened.paneKey)
          return { kind: 'navigated' }
        }
      } finally {
        acquired.release()
      }
    }
    return isCurrent() ? { kind: 'unavailable' } : { kind: 'stale' }
  } finally {
    for (const probe of acquiredProbes.values()) {
      probe.release()
    }
  }
}
