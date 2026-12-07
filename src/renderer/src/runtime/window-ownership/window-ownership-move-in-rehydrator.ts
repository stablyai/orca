import {
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import {
  MAIN_WINDOW_KEY,
  type WindowOwnershipSnapshot
} from '../../../../shared/window-ownership/window-claims'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import {
  isWorkspaceKey,
  normalizeWorkspaceSessionKeyToWorkspaceId,
  worktreeWorkspaceKey,
  type WorkspaceKey
} from '../../../../shared/workspace/identity/workspace-scope'
import {
  getExecutionHostIdFromWorktreeHostIdentity,
  getWorktreeIdFromHostIdentity,
  parseWorktreeHostIdentity
} from '../../../../shared/worktree/host-qualified-identity'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import {
  currentWindowKey,
  getWindowOwnershipSnapshot,
  subscribeWindowOwnershipSnapshot
} from '@/lib/workspace/ownership/window-ownership-client'
import type { AcknowledgedWorkspaceSessionEntries } from '@/lib/workspace/persistence/workspace-session-acknowledged-entries'
import type { AppState } from '@/store/types'

export type MovedInRuntimeWorkspace = {
  readonly identity: string
  readonly workspaceKey: string
}

/**
 * Find runtime-partition workspaces whose ownership just transitioned into `thisWindowKey`
 * (move back, close of another window, gather, or transfer into an existing window).
 */
export function collectMovedInRuntimeWorkspaces(
  prev: WindowOwnershipSnapshot,
  next: WindowOwnershipSnapshot,
  thisWindowKey: string
): Map<ExecutionHostId, MovedInRuntimeWorkspace[]> {
  const byHost = new Map<ExecutionHostId, Map<string, string>>()
  const candidates = new Set<string>([
    ...Object.keys(prev.ownerByWorkspace),
    ...Object.keys(next.ownerByWorkspace)
  ])
  for (const identity of candidates) {
    const prevOwner = prev.ownerByWorkspace[identity] ?? MAIN_WINDOW_KEY
    const nextOwner = next.ownerByWorkspace[identity] ?? MAIN_WINDOW_KEY
    if (prevOwner === thisWindowKey || nextOwner !== thisWindowKey) {
      continue
    }
    const parsed = parseWorktreeHostIdentity(identity)
    if (!parsed) {
      continue
    }
    const hostId = getExecutionHostIdFromWorktreeHostIdentity(parsed)
    if (!hostId || parseExecutionHostId(hostId)?.kind !== 'runtime') {
      continue
    }
    const workspaceKey = normalizeWorkspaceSessionKeyToWorkspaceId(
      getWorktreeIdFromHostIdentity(parsed)
    )
    let entries = byHost.get(hostId)
    if (!entries) {
      entries = new Map()
      byHost.set(hostId, entries)
    }
    entries.set(identity, workspaceKey)
  }
  const result = new Map<ExecutionHostId, MovedInRuntimeWorkspace[]>()
  for (const [hostId, entries] of byHost) {
    result.set(
      hostId,
      [...entries.entries()].map(([identity, workspaceKey]) => ({ identity, workspaceKey }))
    )
  }
  return result
}

export type WindowOwnershipMoveInRehydratorDeps = {
  readonly store: {
    getState: () => AppState
    subscribe: (listener: (state: AppState) => void) => () => void
  }
  readonly getSession: (hostId: ExecutionHostId) => Promise<WorkspaceSessionState>
  readonly acknowledged: Pick<AcknowledgedWorkspaceSessionEntries, 'forget'>
  readonly getSnapshot?: () => WindowOwnershipSnapshot
  readonly subscribeSnapshot?: (listener: () => void) => () => void
  readonly getWindowKey?: () => string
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
 * holding debounced session writes until `session:get(hostId)` settles.
 */
export function createWindowOwnershipMoveInRehydrator(
  deps: WindowOwnershipMoveInRehydratorDeps
): WindowOwnershipMoveInRehydrator {
  const getSnapshot = deps.getSnapshot ?? getWindowOwnershipSnapshot
  const subscribeSnapshot = deps.subscribeSnapshot ?? subscribeWindowOwnershipSnapshot
  const getWindowKey = deps.getWindowKey ?? currentWindowKey

  let disposed = false
  let prevSnapshot = getSnapshot()
  let inFlightCount = 0
  const pendingByHost = new Map<ExecutionHostId, Map<string, string>>()
  const inFlightPromises = new Set<Promise<void>>()

  const isWriteHeld = (): boolean => inFlightCount > 0 || pendingByHost.size > 0

  const waitForWriteHold = async (): Promise<void> => {
    while (inFlightPromises.size > 0) {
      await Promise.allSettled(inFlightPromises)
    }
  }

  const applyHostRehydration = (
    hostId: ExecutionHostId,
    entries: readonly MovedInRuntimeWorkspace[],
    session: WorkspaceSessionState
  ): void => {
    const snapshot = getSnapshot()
    const thisKey = getWindowKey()
    const stillOwned = [
      ...new Set(
        entries
          .filter(
            (entry) => (snapshot.ownerByWorkspace[entry.identity] ?? MAIN_WINDOW_KEY) === thisKey
          )
          .map((entry) => entry.workspaceKey)
      )
    ]
    if (stillOwned.length === 0) {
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
      const promise = deps
        .getSession(hostId)
        .then(
          (session) => {
            if (!disposed) {
              applyHostRehydration(hostId, entries, session)
            }
          },
          (error: unknown) => {
            if (!disposed) {
              deps.onError?.(hostId, error)
            }
          }
        )
        .finally(() => {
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
      unsubSnapshot()
      unsubStore()
    }
  }
}
