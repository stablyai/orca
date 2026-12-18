import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { makePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'

export function indexPersistedPtyWorktreeBindings(
  session: WorkspaceSessionState | null | undefined
): ReadonlyMap<string, string> {
  const worktreeIdByPtyId = new Map<string, string>()
  const ambiguousPtyIds = new Set<string>()
  const bind = (ptyId: string | null | undefined, worktreeId: string): void => {
    if (!ptyId || ambiguousPtyIds.has(ptyId)) {
      return
    }
    const existingWorktreeId = worktreeIdByPtyId.get(ptyId)
    if (existingWorktreeId && existingWorktreeId !== worktreeId) {
      // Duplicate stale bindings must not attribute a live PTY by workspace iteration order.
      worktreeIdByPtyId.delete(ptyId)
      ambiguousPtyIds.add(ptyId)
      return
    }
    worktreeIdByPtyId.set(ptyId, worktreeId)
  }

  for (const [worktreeId, tabs] of Object.entries(session?.tabsByWorktree ?? {})) {
    for (const tab of tabs) {
      bind(tab.ptyId, worktreeId)
      bind(session?.remoteSessionIdsByTabId?.[tab.id], worktreeId)
      const layout = session?.terminalLayoutsByTabId[tab.id]
      for (const ptyId of Object.values(layout?.ptyIdsByLeafId ?? {})) {
        bind(ptyId, worktreeId)
      }
    }
  }
  return worktreeIdByPtyId
}

type PersistedPtySurface = {
  worktreeId: string
  tabId: string
  paneKey: string | undefined
  incarnationId: string | undefined
}

// A null entry means conflicting owners. Only a missing entry permits inventory-only recovery.
export function indexPersistedPtySurfaceBindings(
  session: WorkspaceSessionState | null | undefined
): ReadonlyMap<string, PersistedPtySurface | null> {
  const bindingByPtyId = new Map<string, PersistedPtySurface | null>()
  const bind = (ptyId: string, worktreeId: string, tabId: string, paneKey?: string) => {
    const existing = bindingByPtyId.get(ptyId)
    if (existing === undefined) {
      bindingByPtyId.set(ptyId, {
        worktreeId,
        tabId,
        paneKey,
        incarnationId: paneKey && session?.terminalPtyIncarnationsByPaneKey?.[paneKey]
      })
    } else if (
      existing &&
      (existing.worktreeId !== worktreeId ||
        existing.tabId !== tabId ||
        existing.paneKey !== paneKey)
    ) {
      bindingByPtyId.set(ptyId, null)
    }
  }
  for (const [worktreeId, tabs] of Object.entries(session?.tabsByWorktree ?? {})) {
    for (const tab of tabs) {
      const layout = session?.terminalLayoutsByTabId?.[tab.id]
      // Restore synthesizes a pane from the row only when there is no stored layout.
      if (!layout && tab.ptyId) {
        bind(tab.ptyId, worktreeId, tab.id)
      }
      for (const [leafId, ptyId] of Object.entries(layout?.ptyIdsByLeafId ?? {})) {
        if (ptyId) {
          bind(ptyId, worktreeId, tab.id, makePaneKey(tab.id, leafId))
        }
      }
    }
  }
  return bindingByPtyId
}

export function setsEqual<T>(a: ReadonlySet<T>, b: ReadonlySet<T>): boolean {
  if (a.size !== b.size) {
    return false
  }
  for (const value of a) {
    if (!b.has(value)) {
      return false
    }
  }
  return true
}

export type PersistedPtyBindingIndexes = {
  worktreeIdByPtyId: ReadonlyMap<string, string>
  surfaceByPtyId: ReturnType<typeof indexPersistedPtySurfaceBindings>
}
