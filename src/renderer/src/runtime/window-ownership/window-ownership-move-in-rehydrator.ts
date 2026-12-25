import {
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import {
  MAIN_WINDOW_KEY,
  type WindowOwnershipSnapshot
} from '../../../../shared/window-ownership/window-claims'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import {
  currentWindowKey,
  getWindowOwnershipSnapshot,
  subscribeWindowOwnershipSnapshot
} from '@/lib/workspace/ownership/window-ownership-client'
import type { AcknowledgedWorkspaceSessionEntries } from '@/lib/workspace/persistence/workspace-session-acknowledged-entries'
import type { AppState } from '@/store/types'
import { isEmptyDefaultWorkspaceSession } from '../../../../shared/workspace-session/workspace-session-empty'
import {
  applyMovedInSessionRehydration,
  createBoundedTimerPool
} from './window-ownership-move-in-apply'
import {
  collectMovedInRuntimeWorkspaces,
  type MovedInRuntimeWorkspace
} from './window-ownership-move-in-detection'

export { collectMovedInRuntimeWorkspaces, isEmptyDefaultWorkspaceSession }
export type { MovedInRuntimeWorkspace }

export const DEFAULT_REHYDRATION_RETRY_DELAYS_MS: readonly number[] = [100, 300, 900]
/** Bounds an unsettled `session:get` to match main's 5 s rehydration barrier TTL. */
export const DEFAULT_REHYDRATION_REQUEST_TIMEOUT_MS = 5_000

export type WindowOwnershipMoveInRehydratorDeps = {
  readonly store: {
    getState: () => AppState
    setState?: (patch: Partial<AppState>) => void
    subscribe: (listener: (state: AppState) => void) => () => void
  }
  readonly getSession: (
    hostId: ExecutionHostId,
    options?: {
      readonly workspaceKeys?: readonly string[]
      readonly deferHydrationConfirm?: boolean
    }
  ) => Promise<WorkspaceSessionState>
  /** Workspaces the read has nothing saved for: their live tabs stay, joined by what `show` reads elsewhere. */
  readonly unsaved?: {
    readonly among: (
      session: WorkspaceSessionState,
      workspaceKeys: readonly string[]
    ) => readonly string[]
    readonly show: (hostId: ExecutionHostId, workspaceKeys: readonly string[]) => Promise<void>
  }
  readonly confirmRehydration?: (
    hostId: ExecutionHostId,
    workspaceKeys: readonly string[]
  ) => Promise<void>
  readonly releaseRehydrationBarrier?: (hostId: ExecutionHostId) => Promise<void>
  readonly acknowledged: Pick<AcknowledgedWorkspaceSessionEntries, 'forget'>
  readonly getSnapshot?: () => WindowOwnershipSnapshot
  readonly subscribeSnapshot?: (listener: () => void) => () => void
  readonly getWindowKey?: () => string
  readonly retryDelaysMs?: readonly number[]
  readonly requestTimeoutMs?: number
  readonly onResumeAfterHold: () => void
  readonly runHydration: (apply: () => void) => void
  readonly onError?: (hostId: ExecutionHostId, error: unknown) => void
}

export type WindowOwnershipMoveInRehydrator = {
  readonly isWriteHeld: () => boolean
  readonly waitForWriteHold: () => Promise<void>
  readonly dispose: () => void
}

/**
 * Re-hydrate moved-in runtime-partition workspaces from main before this window can write them,
 * holding debounced session writes until `session:get(hostId)` settles (retrying with backoff,
 * keeping current state on empty-default reads, and releasing main's barrier if retries exhaust).
 */
export function createWindowOwnershipMoveInRehydrator(
  deps: WindowOwnershipMoveInRehydratorDeps
): WindowOwnershipMoveInRehydrator {
  const getSnapshot = deps.getSnapshot ?? getWindowOwnershipSnapshot
  const subscribeSnapshot = deps.subscribeSnapshot ?? subscribeWindowOwnershipSnapshot
  const getWindowKey = deps.getWindowKey ?? currentWindowKey
  const retryDelaysMs = deps.retryDelaysMs ?? DEFAULT_REHYDRATION_RETRY_DELAYS_MS
  const requestTimeoutMs = deps.requestTimeoutMs ?? DEFAULT_REHYDRATION_REQUEST_TIMEOUT_MS

  let disposed = false
  let prevSnapshot = getSnapshot()
  let inFlightCount = 0
  const pendingByHost = new Map<ExecutionHostId, Map<string, string>>()
  const inFlightPromises = new Set<Promise<void>>()
  const timers = createBoundedTimerPool()

  const isWriteHeld = (): boolean => inFlightCount > 0 || pendingByHost.size > 0

  const waitForWriteHold = async (): Promise<void> => {
    while (inFlightPromises.size > 0) {
      await Promise.allSettled(inFlightPromises)
    }
  }

  const releaseBarrierBounded = async (hostId: ExecutionHostId): Promise<void> => {
    if (!deps.releaseRehydrationBarrier || disposed) {
      return
    }
    try {
      await timers.raceWithTimeout(
        deps.releaseRehydrationBarrier(hostId),
        Math.min(requestTimeoutMs, 1_000),
        'session:release-rehydration-barrier'
      )
    } catch {
      // Main's barrier TTL guarantees fallback even if the release IPC fails or hangs.
    }
  }

  const ownedWorkspaceKeysOf = (entries: readonly MovedInRuntimeWorkspace[]): string[] => {
    const snapshot = getSnapshot()
    const thisKey = getWindowKey()
    return [
      ...new Set(
        entries
          .filter(
            (entry) => (snapshot.ownerByWorkspace[entry.identity] ?? MAIN_WINDOW_KEY) === thisKey
          )
          .map((entry) => entry.workspaceKey)
      )
    ]
  }

  const applyHostRehydration = (
    hostId: ExecutionHostId,
    entries: readonly MovedInRuntimeWorkspace[],
    session: WorkspaceSessionState
  ): { readonly applied: readonly string[]; readonly unsaved: readonly string[] } | null => {
    const stillOwned = ownedWorkspaceKeysOf(entries)
    if (stillOwned.length === 0) {
      return null
    }
    if (isEmptyDefaultWorkspaceSession(session)) {
      // Never wipe live tabs with an empty-default / unpersisted partition read; leave main's unhydrated guard armed.
      deps.acknowledged.forget(hostId)
      return { applied: [], unsaved: stillOwned }
    }
    const unsaved = deps.unsaved?.among(session, stillOwned) ?? []
    const applied = stillOwned.filter((key) => !unsaved.includes(key))
    if (applied.length === 0) {
      deps.acknowledged.forget(hostId)
      return { applied, unsaved }
    }
    const isRuntimePartition = parseExecutionHostId(hostId)?.kind === 'runtime'
    deps.runHydration(() => {
      applyMovedInSessionRehydration({
        store: deps.store,
        isRuntimePartition,
        snapshot: getSnapshot(),
        entries,
        stillOwned: applied,
        session
      })
      deps.acknowledged.forget(hostId)
    })
    return { applied, unsaved }
  }

  const rehydrateHostWithRetry = async (
    hostId: ExecutionHostId,
    entries: readonly MovedInRuntimeWorkspace[]
  ): Promise<void> => {
    let lastError: unknown = null
    const isRuntimePartition = parseExecutionHostId(hostId)?.kind === 'runtime'
    const deadline = Date.now() + requestTimeoutMs
    for (let attempt = 0; attempt <= retryDelaysMs.length; attempt += 1) {
      const stillOwned = ownedWorkspaceKeysOf(entries)
      if (disposed || stillOwned.length === 0) {
        return
      }
      const remainingMs = deadline - Date.now()
      if (remainingMs <= 0) {
        lastError ??= new Error(`session:get timed out after ${requestTimeoutMs}ms`)
        break
      }
      try {
        const readOptions = isRuntimePartition
          ? deps.confirmRehydration
            ? { deferHydrationConfirm: true }
            : undefined
          : { workspaceKeys: stillOwned, deferHydrationConfirm: true }
        const session = await timers.raceWithTimeout(
          deps.getSession(hostId, readOptions),
          remainingMs,
          'session:get'
        )
        if (disposed) {
          return
        }
        const result = applyHostRehydration(hostId, entries, session)
        if (!result) {
          return
        }
        const { applied, unsaved } = result
        if (unsaved.length > 0 && deps.unsaved) {
          await timers.raceWithTimeout(
            deps.unsaved.show(hostId, unsaved),
            Math.max(1, deadline - Date.now()),
            'move-in without saved tabs'
          )
        }
        if (applied.length > 0 && deps.confirmRehydration) {
          try {
            await timers.raceWithTimeout(
              deps.confirmRehydration(hostId, applied),
              Math.max(deadline - Date.now(), Math.min(requestTimeoutMs, 1_000)),
              'session:confirm-rehydration'
            )
          } catch {
            // Hydration already applied locally; lift write hold without dropping unhydrated guard.
            await releaseBarrierBounded(hostId)
          }
        }
        if (unsaved.length > 0) {
          await releaseBarrierBounded(hostId)
        }
        return
      } catch (error) {
        lastError = error
        const waitMs = attempt < retryDelaysMs.length ? retryDelaysMs[attempt]! : 0
        if (attempt < retryDelaysMs.length && deadline - Date.now() > waitMs) {
          const keepGoing = await timers.sleep(waitMs)
          if (!keepGoing) {
            return
          }
        } else if (deadline - Date.now() <= 0) {
          break
        }
      }
    }
    if (disposed) {
      return
    }
    deps.onError?.(hostId, lastError)
    // Lift main's write hold while keeping unhydrated omission protection armed.
    await releaseBarrierBounded(hostId)
  }

  const drainPending = (): void => {
    if (disposed || pendingByHost.size === 0 || !deps.store.getState().workspaceSessionReady) {
      return
    }
    const batch = [...pendingByHost.entries()].map(
      ([hostId, entries]) =>
        [
          hostId,
          [...entries.entries()].map(([identity, workspaceKey]) => ({ identity, workspaceKey }))
        ] as const
    )
    pendingByHost.clear()
    for (const [hostId, entries] of batch) {
      inFlightCount += 1
      const promise = rehydrateHostWithRetry(hostId, entries).finally(() => {
        inFlightCount -= 1
        inFlightPromises.delete(promise)
        if (disposed) {
          return
        }
        if (pendingByHost.size > 0 && deps.store.getState().workspaceSessionReady) {
          drainPending()
          return
        }
        if (!isWriteHeld()) {
          deps.onResumeAfterHold()
        }
      })
      inFlightPromises.add(promise)
    }
  }

  const unsubSnapshot = subscribeSnapshot(() => {
    if (disposed) {
      return
    }
    const nextSnapshot = getSnapshot()
    const movedIn = collectMovedInRuntimeWorkspaces(prevSnapshot, nextSnapshot, getWindowKey())
    prevSnapshot = nextSnapshot
    if (movedIn.size === 0) {
      return
    }
    for (const [hostId, entries] of movedIn) {
      let hostMap = pendingByHost.get(hostId)
      if (!hostMap) {
        hostMap = new Map()
        pendingByHost.set(hostId, hostMap)
      }
      for (const entry of entries) {
        hostMap.set(entry.identity, entry.workspaceKey)
      }
    }
    drainPending()
  })

  const unsubStore = deps.store.subscribe((state) => {
    if (!disposed && state.workspaceSessionReady && pendingByHost.size > 0) {
      drainPending()
    }
  })

  return {
    isWriteHeld,
    waitForWriteHold,
    dispose: () => {
      disposed = true
      pendingByHost.clear()
      timers.dispose()
      unsubSnapshot()
      unsubStore()
    }
  }
}
