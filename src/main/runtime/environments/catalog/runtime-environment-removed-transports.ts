import { watchRuntimeEnvironmentRegistry } from './runtime-environment-preference'
import { isKeptRuntimeHost, readKnownRuntimeHostIds } from './runtime-known-host-ids'
import { onRuntimeEnvironmentTransportPublished } from '../connections/runtime-environment-transport-publication'
import type * as TransportRetirement from '../connections/runtime-environment-transport-retirement'

const FIRST_RETRY_MS = 1_000
const MAX_RETRY_MS = 60_000

type RemovedRuntimeEnvironmentReconcilerDeps = {
  /** The hosts this computer still keeps; null when that can't be read. */
  readKnown: () => Promise<ReadonlySet<string> | null>
  /** Ids holding anything that can dial: sockets, status owners, streams, browser routes. */
  listHeldIds: () => Iterable<string>
  /** Called in the read's continuation, so a same-id re-add, which resolves through a later
   *  registry read, cannot publish before it. */
  retire: (environmentId: string) => Promise<void> | void
  /** Runs before each read, so nothing async separates a read's result from the retirement. */
  load?: () => Promise<void>
}

export type RemovedRuntimeEnvironmentReconciler = { request: () => void; stop: () => void }

/** Retires the transports of servers that leave the saved list, whoever removed them (Settings,
 *  `orca environment rm`, a script) (#20995). Gone means listed by the last read or still holding
 *  a transport, and not kept now. A server still held after its retirement, or a read that fails
 *  while something could need retiring, is retried on one timer (1 s doubling to 60 s) that
 *  resets once nothing is left. An unreadable list retires nothing.
 *  Limit, the same as Settings' Remove: retirement is eventual, not a fence. A dial already in
 *  flight when the registry is rewritten can open once more before it is retired. */
export function createRemovedRuntimeEnvironmentReconciler(
  deps: RemovedRuntimeEnvironmentReconcilerDeps
): RemovedRuntimeEnvironmentReconciler {
  let lastKnown: ReadonlySet<string> | null = null
  let stopped = false
  let running = false
  let requested = false
  let retryMs = 0
  let retryTimer: ReturnType<typeof setTimeout> | undefined

  const request = (): void => {
    if (stopped) {
      return
    }
    requested = true
    if (!running) {
      void run()
    }
  }
  // Armed at most once at a time, so one cycle advances the backoff once.
  const retryLater = (): void => {
    if (stopped || retryTimer) {
      return
    }
    retryMs = Math.min(Math.max(FIRST_RETRY_MS, retryMs * 2), MAX_RETRY_MS)
    retryTimer = setTimeout(() => {
      retryTimer = undefined
      request()
    }, retryMs)
    retryTimer.unref?.()
  }
  // Returns whether anything may still need retiring.
  const reconcileOnce = async (): Promise<boolean> => {
    await deps.load?.()
    const known = await deps.readKnown()
    if (stopped) {
      return false
    }
    if (!known) {
      // Retry only when something could need retiring, so a list that never existed converges.
      return (lastKnown?.size ?? 0) > 0 || [...deps.listHeldIds()].length > 0
    }
    const removed = new Set<string>()
    for (const environmentId of [...(lastKnown ?? []), ...deps.listHeldIds()]) {
      if (!isKeptRuntimeHost(environmentId, known)) {
        removed.add(environmentId)
      }
    }
    lastKnown = known
    for (const environmentId of removed) {
      const warn = (error: unknown): void =>
        console.warn('[runtime-environments] removed server retirement failed:', {
          environmentId,
          error
        })
      try {
        void Promise.resolve(deps.retire(environmentId)).catch(warn)
      } catch (error) {
        warn(error)
      }
    }
    // A step that threw, or a part released later, leaves the server held for a later pass.
    const held = new Set(deps.listHeldIds())
    return [...removed].some((environmentId) => held.has(environmentId))
  }
  const run = async (): Promise<void> => {
    running = true
    try {
      while (requested && !stopped) {
        requested = false
        let unsettled = true
        try {
          unsettled = await reconcileOnce()
        } catch (error) {
          console.warn('[runtime-environments] removed server reconcile failed:', error)
        }
        if (!unsettled) {
          retryMs = 0
          clearTimeout(retryTimer)
          retryTimer = undefined
        } else if (!requested) {
          retryLater()
        }
      }
    } finally {
      running = false
    }
  }
  // A transport for a server the last read did not list may come from a caller that resolved it
  // before its removal; a fresh read decides.
  const stopPublications = onRuntimeEnvironmentTransportPublished((environmentId) => {
    if (!lastKnown || !isKeptRuntimeHost(environmentId, lastKnown)) {
      request()
    }
  })
  return {
    request,
    stop: () => {
      stopped = true
      clearTimeout(retryTimer)
      stopPublications()
    }
  }
}

/** Headless hosts register no Settings handlers, so this watch is how they hear a removal. */
export function watchRemovedRuntimeEnvironmentTransports(
  userDataPath: string,
  sweepAfter: Promise<void>
): () => void {
  let connections: typeof TransportRetirement | undefined
  const reconciler = createRemovedRuntimeEnvironmentReconciler({
    // Loaded only once the registry changes or a transport publishes, never at startup.
    load: async () => {
      connections ??= await import('../connections/runtime-environment-transport-retirement')
    },
    readKnown: () => readKnownRuntimeHostIds(userDataPath),
    listHeldIds: () => connections?.listRuntimeEnvironmentTransportIds() ?? [],
    retire: (environmentId) => connections?.retireRemoteRuntimeTransports(environmentId)
  })
  const stopWatch = watchRuntimeEnvironmentRegistry(
    userDataPath,
    reconciler.request,
    'Removed server',
    { sweepAfter }
  )
  return () => {
    reconciler.stop()
    stopWatch()
  }
}
