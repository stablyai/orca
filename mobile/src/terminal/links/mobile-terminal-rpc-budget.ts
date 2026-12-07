import type { HostStackNavigationOptions } from '../../navigation/host-stack-navigation'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import {
  computeRouteRpcDeadline,
  DEADLINE_EXCEEDED,
  raceWithDeadline,
  type RpcClientPool
} from './mobile-terminal-focus-transport'
import type { LateRelayTracker } from './mobile-terminal-late-relay'
import type { MobileTerminalHostPlace } from './mobile-terminal-link-target'

function countConnectedPendingPlaces(
  pending: readonly MobileTerminalHostPlace[],
  rpcClients: RpcClientPool,
  acquiredProbes: ReadonlyMap<string, { client: RpcClient }>,
  clientsByHostId: ReadonlyMap<string, RpcClient>
): number {
  if (pending.length === 0) {
    return 0
  }
  const liveClients = new Map(
    rpcClients.getAllClients().map((entry) => [entry.hostId, entry.client])
  )
  let count = 0
  for (const candidate of pending) {
    const client =
      liveClients.get(candidate.hostId) ??
      acquiredProbes.get(candidate.hostId)?.client ??
      clientsByHostId.get(candidate.hostId)
    if (client?.getState() === 'connected') {
      count += 1
    }
  }
  return count
}

/**
 * Races an in-flight route RPC against the request deadline without cutting the active route's budget
 * for unread relay reads or offline alternates; shrinks only once an alternate is actually connected.
 */
export async function raceWithDynamicRpcBudget<T>(args: {
  run: (rpcDeadline: number) => Promise<T>
  pending: MobileTerminalHostPlace[]
  tracker: LateRelayTracker | null
  rpcClients: RpcClientPool
  acquiredProbes: ReadonlyMap<string, { client: RpcClient }>
  clientsByHostId: ReadonlyMap<string, RpcClient>
  deadline: number
}): Promise<T | typeof DEADLINE_EXCEEDED> {
  const { pending, tracker, rpcClients, acquiredProbes, clientsByHostId, deadline } = args
  if (tracker) {
    pending.push(...tracker.drainFresh())
  }
  const startedAt = Date.now()
  if (startedAt >= deadline) {
    return DEADLINE_EXCEEDED
  }
  const countConnected = (): number =>
    countConnectedPendingPlaces(pending, rpcClients, acquiredProbes, clientsByHostId)
  const initialConnected = countConnected()
  const initialDeadline = computeRouteRpcDeadline({
    now: startedAt,
    deadline,
    remainingRouteCount: initialConnected + 1
  })
  const canShrinkLater =
    (tracker !== null && tracker.pendingCount() > 0) || initialConnected < pending.length
  if (!canShrinkLater) {
    return raceWithDeadline(args.run(initialDeadline), initialDeadline)
  }
  const promise = args.run(initialDeadline)
  let timer: ReturnType<typeof setTimeout> | null = null
  let timedOut = false
  let activeDeadline = initialDeadline
  let resolveTimeout = (): void => {}
  const timeoutPromise = new Promise<typeof DEADLINE_EXCEEDED>((resolve) => {
    resolveTimeout = () => {
      timedOut = true
      resolve(DEADLINE_EXCEEDED)
    }
  })
  const reschedule = (nextDeadline: number): void => {
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
    const waitMs = nextDeadline - Date.now()
    if (waitMs <= 0) {
      resolveTimeout()
      return
    }
    timer = setTimeout(resolveTimeout, waitMs)
  }
  const guarded = promise.catch((error) => {
    if (timedOut) {
      return DEADLINE_EXCEEDED
    }
    throw error
  })
  reschedule(activeDeadline)
  const watchedHostIds = new Set<string>()
  const unsubHosts: (() => void)[] = []
  const watchPendingHosts = (): void => {
    for (const candidate of pending) {
      if (!watchedHostIds.has(candidate.hostId)) {
        watchedHostIds.add(candidate.hostId)
        unsubHosts.push(rpcClients.subscribeHostState(candidate.hostId, updateBudget))
      }
    }
  }
  const updateBudget = (): void => {
    if (tracker?.hasFresh()) {
      pending.push(...tracker.drainFresh())
    }
    watchPendingHosts()
    const nextDeadline = computeRouteRpcDeadline({
      now: startedAt,
      deadline,
      remainingRouteCount: countConnected() + 1
    })
    if (nextDeadline < activeDeadline) {
      activeDeadline = nextDeadline
      reschedule(nextDeadline)
    }
  }
  watchPendingHosts()
  const unsubTracker = tracker?.subscribe(updateBudget) ?? (() => {})
  const unsubAllHosts = rpcClients.subscribeAllHosts(updateBudget)
  try {
    return await Promise.race([guarded, timeoutPromise])
  } finally {
    unsubTracker()
    unsubAllHosts()
    for (const unsub of unsubHosts) {
      unsub()
    }
    if (timer !== null) {
      clearTimeout(timer)
    }
  }
}

/** Runs terminal navigation under both the shared deadline and the caller's lifetime abort signal. */
export async function navigateTerminalPlaceWithLifetime(args: {
  navigate: (options: HostStackNavigationOptions) => void | boolean | Promise<void | boolean>
  deadline: number
  isCurrent: () => boolean
  signal?: AbortSignal
}): Promise<'navigated' | 'stale' | 'unavailable'> {
  const navAbort = new AbortController()
  const onAbort = (): void => navAbort.abort()
  args.signal?.addEventListener('abort', onAbort, { once: true })
  try {
    if (!args.isCurrent()) {
      navAbort.abort()
      return 'stale'
    }
    const outcome = await raceWithDeadline(
      Promise.resolve(args.navigate({ deadline: args.deadline, signal: navAbort.signal })),
      args.deadline
    )
    if (outcome === DEADLINE_EXCEEDED || !args.isCurrent()) {
      navAbort.abort()
    }
    if (!args.isCurrent()) {
      return 'stale'
    }
    return outcome === DEADLINE_EXCEEDED || outcome === false ? 'unavailable' : 'navigated'
  } finally {
    args.signal?.removeEventListener('abort', onAbort)
  }
}
