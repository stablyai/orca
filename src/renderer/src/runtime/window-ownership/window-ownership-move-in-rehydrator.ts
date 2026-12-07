import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import {
  MAIN_WINDOW_KEY,
  type WindowOwnershipSnapshot
} from '../../../../shared/window-ownership/window-claims'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import {
  isWorkspaceKey,
  worktreeWorkspaceKey,
  type WorkspaceKey
} from '../../../../shared/workspace/identity/workspace-scope'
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
  collectMovedInRuntimeWorkspaces,
  type MovedInRuntimeWorkspace
} from './window-ownership-move-in-detection'

export { collectMovedInRuntimeWorkspaces, isEmptyDefaultWorkspaceSession }
export type { MovedInRuntimeWorkspace }

export const DEFAULT_REHYDRATION_RETRY_DELAYS_MS: readonly number[] = [100, 300, 900]

export type WindowOwnershipMoveInRehydratorDeps = {
  readonly store: {
    getState: () => AppState
    subscribe: (listener: (state: AppState) => void) => () => void
  }
  readonly getSession: (hostId: ExecutionHostId) => Promise<WorkspaceSessionState>
  readonly releaseRehydrationBarrier?: (hostId: ExecutionHostId) => Promise<void>
  readonly acknowledged: Pick<AcknowledgedWorkspaceSessionEntries, 'forget'>
  readonly getSnapshot?: () => WindowOwnershipSnapshot
  readonly subscribeSnapshot?: (listener: () => void) => () => void
  readonly getWindowKey?: () => string
  readonly retryDelaysMs?: readonly number[]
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

  let disposed = false
  let prevSnapshot = getSnapshot()
  let inFlightCount = 0
  const pendingByHost = new Map<ExecutionHostId, Map<string, string>>()
  const inFlightPromises = new Set<Promise<void>>()
  const activeRetryTimers = new Set<{
    readonly timer: ReturnType<typeof setTimeout>
    readonly cancel: () => void
  }>()

  const isWriteHeld = (): boolean => inFlightCount > 0 || pendingByHost.size > 0

  const waitForWriteHold = async (): Promise<void> => {
    while (inFlightPromises.size > 0) {
      await Promise.allSettled(inFlightPromises)
    }
  }

  const sleepForRetry = (delayMs: number): Promise<boolean> =>
    new Promise<boolean>((resolve) => {
      if (disposed) {
        resolve(false)
        return
      }
      const handle = {
        timer: setTimeout(() => {
          activeRetryTimers.delete(handle)
          resolve(!disposed)
        }, delayMs),
        cancel: () => {
          clearTimeout(handle.timer)
          activeRetryTimers.delete(handle)
          resolve(false)
        }
      }
      activeRetryTimers.add(handle)
    })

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
  ): void => {
    const stillOwned = ownedWorkspaceKeysOf(entries)
    if (stillOwned.length === 0) {
      return
    }
    if (isEmptyDefaultWorkspaceSession(session)) {
      // Never wipe live tabs with an empty-default / unpersisted partition read.
      deps.acknowledged.forget(hostId)
      return
    }
    const validKeys: WorkspaceKey[] = stillOwned.map((key) =>
      isWorkspaceKey(key) ? key : worktreeWorkspaceKey(key)
    )
    deps.runHydration(() => {
      const state = deps.store.getState()
      state.hydrateWorkspaceSession(session, {
        replaceWorkspaceKeys: stillOwned,
        additionalValidWorkspaceKeys: validKeys,
        preserveActiveSelection: true
      })
      state.hydrateTabsSession(session, {
        replaceWorkspaceKeys: stillOwned,
        additionalValidWorkspaceKeys: validKeys
      })
      state.hydrateBrowserSession(session, {
        replaceWorkspaceKeys: stillOwned,
        additionalValidWorkspaceKeys: validKeys
      })
      if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
        state.reconcileWorktreeTabModels(stillOwned)
      }
      deps.acknowledged.forget(hostId)
    })
  }

  const rehydrateHostWithRetry = async (
    hostId: ExecutionHostId,
    entries: readonly MovedInRuntimeWorkspace[]
  ): Promise<void> => {
    let lastError: unknown = null
    for (let attempt = 0; attempt <= retryDelaysMs.length; attempt += 1) {
      if (disposed || ownedWorkspaceKeysOf(entries).length === 0) {
        return
      }
      try {
        const session = await deps.getSession(hostId)
        if (!disposed) {
          applyHostRehydration(hostId, entries, session)
        }
        return
      } catch (error) {
        lastError = error
        if (attempt < retryDelaysMs.length) {
          const keepGoing = await sleepForRetry(retryDelaysMs[attempt]!)
          if (!keepGoing) {
            return
          }
        }
      }
    }
    if (disposed) {
      return
    }
    deps.onError?.(hostId, lastError)
    // Fall back to pre-fix behavior instead of leaving main's barrier wedged for writes/shutdown.
    if (deps.releaseRehydrationBarrier) {
      try {
        await deps.releaseRehydrationBarrier(hostId)
      } catch {
        // Main's barrier TTL guarantees fallback even if the release IPC fails.
      }
    }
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
      for (const handle of activeRetryTimers) {
        handle.cancel()
      }
      unsubSnapshot()
      unsubStore()
    }
  }
}
