import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import {
  acquireConnectedHostClient,
  computePendingRelayWaitDeadline,
  computeRouteConnectDeadline,
  sortPlacesConnectedFirst,
  takeNextPendingPlace,
  type RpcClientPool
} from './mobile-terminal-focus-transport'
import type {
  MobileTerminalHostPlace,
  MobileTerminalRelayedHostCandidate
} from './mobile-terminal-link-target'
import { hostPlaceKey, type LateRelayState } from './mobile-terminal-relay-discovery'

export type LateRelayTracker = {
  drainFresh: () => MobileTerminalHostPlace[]
  hasFresh: () => boolean
  hasFreshForOtherHost: (hostId: string) => boolean
  pendingCount: () => number
  subscribe: (listener: () => void) => () => void
  dispose: () => void
  waitForNextBatch: (args: {
    deadline: number
    requestBudgetMs: number
    isCurrent: () => boolean
  }) => Promise<MobileTerminalHostPlace[]>
}

/** Continuously consumes in-flight relay reads while routes execute, surfacing unseen alternates as they settle. */
export function createLateRelayTracker<TResolution>(args: {
  state: LateRelayState
  seenPlaceKeys: Set<string>
  clientsByHostId: ReadonlyMap<string, RpcClient>
  resolve: (relayedHosts: readonly MobileTerminalRelayedHostCandidate[]) => TResolution
  extractUsablePlaces: (
    resolution: TResolution,
    counts: { pendingCount: number; failedCount: number }
  ) => readonly MobileTerminalHostPlace[] | null
}): LateRelayTracker {
  const remaining = new Set(args.state.pendingRelayReads)
  const listeners = new Set<() => void>()
  let freshQueue: MobileTerminalHostPlace[] = []
  let disposed = false

  const notify = (): void => {
    for (const listener of Array.from(listeners)) {
      listener()
    }
  }

  const collectUnseen = (): void => {
    const places = args.extractUsablePlaces(args.resolve(args.state.relayedHosts), {
      pendingCount: remaining.size,
      failedCount: args.state.failedRelayReadCount
    })
    if (!places) {
      return
    }
    const unseen = places.filter((place) => !args.seenPlaceKeys.has(hostPlaceKey(place)))
    if (unseen.length === 0) {
      return
    }
    for (const place of unseen) {
      args.seenPlaceKeys.add(hostPlaceKey(place))
    }
    freshQueue = sortPlacesConnectedFirst([...freshQueue, ...unseen], args.clientsByHostId)
  }

  for (const entry of Array.from(remaining)) {
    void entry.promise
      .then(
        (hosts) => hosts,
        () => null
      )
      .then((hosts) => {
        if (disposed || !remaining.delete(entry)) {
          return
        }
        args.state.pendingRelayReads = [...remaining]
        if (hosts === null) {
          args.state.failedRelayReadCount += 1
        } else {
          args.state.relayedHosts.push(...hosts)
        }
        collectUnseen()
        notify()
      })
  }

  const drainFresh = (): MobileTerminalHostPlace[] => {
    const batch = freshQueue
    freshQueue = []
    return batch
  }

  const subscribe = (listener: () => void): (() => void) => {
    listeners.add(listener)
    return () => listeners.delete(listener)
  }

  const waitForNextBatch = async (waitArgs: {
    deadline: number
    requestBudgetMs: number
    isCurrent: () => boolean
  }): Promise<MobileTerminalHostPlace[]> => {
    const initial = drainFresh()
    if (initial.length > 0) {
      return initial
    }
    const minRouteReserveMs = Math.min(
      250,
      Math.max(1, Math.floor(waitArgs.requestBudgetMs * 0.05))
    )
    while (remaining.size > 0 && waitArgs.isCurrent()) {
      const now = Date.now()
      const remainingMs = waitArgs.deadline - now
      if (remainingMs <= minRouteReserveMs) {
        break
      }
      const boundedDeadline = Math.min(
        computePendingRelayWaitDeadline(now, waitArgs.deadline),
        waitArgs.deadline - minRouteReserveMs
      )
      const waitMs = Math.max(1, boundedDeadline - now)
      await new Promise<void>((resolve) => {
        let settled = false
        const finish = (): void => {
          if (settled) {
            return
          }
          settled = true
          clearTimeout(timer)
          unsub()
          resolve()
        }
        const check = (): void => {
          if (freshQueue.length > 0 || remaining.size === 0 || !waitArgs.isCurrent()) {
            finish()
          }
        }
        const unsub = subscribe(check)
        const timer = setTimeout(finish, waitMs)
        check()
      })
      const batch = drainFresh()
      if (batch.length > 0) {
        return batch
      }
    }
    return drainFresh()
  }

  return {
    drainFresh,
    hasFresh: () => freshQueue.length > 0,
    hasFreshForOtherHost: (hostId) => freshQueue.some((place) => place.hostId !== hostId),
    pendingCount: () => remaining.size,
    subscribe,
    dispose: () => {
      disposed = true
      listeners.clear()
    },
    waitForNextBatch
  }
}

/**
 * Picks the next pending route (connected-first) and acquires its host client, yielding when either a known
 * alternate reconnects or a pending relay read yields a new alternate host during an offline wait.
 */
export async function acquireNextPendingRoute(args: {
  pending: MobileTerminalHostPlace[]
  yieldedPlaces: Set<MobileTerminalHostPlace>
  rpcClients: RpcClientPool
  acquiredProbes: ReadonlyMap<string, { client: RpcClient }>
  clientsByHostId: ReadonlyMap<string, RpcClient>
  tracker: LateRelayTracker | null
  deadline: number
  isCurrent: () => boolean
}): Promise<{
  place: MobileTerminalHostPlace
  acquired: { client: RpcClient; release: () => void } | null
}> {
  const { pending, yieldedPlaces, rpcClients, acquiredProbes, clientsByHostId, tracker } = args
  if (tracker) {
    pending.push(...tracker.drainFresh())
  }
  const { place, liveClient } = takeNextPendingPlace(
    pending,
    rpcClients,
    acquiredProbes,
    clientsByHostId
  )
  const connectDeadline = computeRouteConnectDeadline({
    now: Date.now(),
    deadline: args.deadline,
    remainingPlaces: [place, ...pending]
  })
  const canYield = !yieldedPlaces.has(place)
  const alternateHostIds = canYield
    ? [...new Set(pending.map((candidate) => candidate.hostId).filter((id) => id !== place.hostId))]
    : []
  const canInterruptFromRelay = canYield && tracker !== null && tracker.pendingCount() > 0
  let yieldedToAlternate = false
  const acquired = await acquireConnectedHostClient(
    rpcClients,
    place.hostId,
    args.isCurrent,
    connectDeadline,
    liveClient,
    alternateHostIds.length > 0 || canInterruptFromRelay
      ? {
          alternateHostIds,
          onYieldToAlternate: () => {
            yieldedToAlternate = true
          },
          ...(canInterruptFromRelay
            ? {
                subscribeInterrupt: tracker.subscribe,
                shouldInterrupt: () => tracker.hasFreshForOtherHost(place.hostId)
              }
            : {})
        }
      : undefined
  )
  if (tracker) {
    pending.push(...tracker.drainFresh())
  }
  if (!acquired && yieldedToAlternate && canYield) {
    yieldedPlaces.add(place)
    pending.push(place)
  }
  return { place, acquired }
}

export {
  navigateTerminalPlaceWithLifetime,
  raceWithDynamicRpcBudget
} from './mobile-terminal-rpc-budget'
