import type { StateCreator } from 'zustand'
import type { AppState } from '../../types'
import { runtimeEnvironmentIdForWorkspaceOwner } from '@/lib/workspace/ownership/resolve-owner'
import { rebasePathInsideRoot } from '../../../../../shared/file-access/cross-platform-path'
import {
  restoreRecentlyClosedTabPosition,
  type RecentlyClosedTabPosition
} from '../../slices/tabs/recently-closed-tab-position'

/** Reopen user-closed terminals as fresh shells at original cwd, never old PTYs, scrollback or agent sessions (Ghostty semantics). */
export type ClosedTerminalTabSnapshot = {
  /** The closed tab's id; a reopened tab gets a new one. */
  tabId: string
  title: string
  closedAt: number
  startupCwd?: string
  shellOverride?: string
  customTitle?: string
  color?: string
  position?: RecentlyClosedTabPosition
}

const MAX_RECENT_CLOSED_TERMINAL_TABS = 10

// Partial single-slice test stores can omit these maps.
export function pushClosedTerminalTabSnapshot(
  map: Record<string, ClosedTerminalTabSnapshot[]> | undefined,
  worktreeId: string,
  snapshot: ClosedTerminalTabSnapshot
): Record<string, ClosedTerminalTabSnapshot[]> {
  return {
    ...map,
    [worktreeId]: [snapshot, ...(map?.[worktreeId] ?? [])].slice(0, MAX_RECENT_CLOSED_TERMINAL_TABS)
  }
}

export function remapClosedTerminalTabSnapshotCwds(
  snapshots: ClosedTerminalTabSnapshot[],
  oldWorktreePath: string,
  newWorktreePath: string
): ClosedTerminalTabSnapshot[] {
  return snapshots.map((snapshot) => {
    const startupCwd =
      snapshot.startupCwd &&
      rebasePathInsideRoot(snapshot.startupCwd, oldWorktreePath, newWorktreePath)
    return startupCwd ? { ...snapshot, startupCwd } : snapshot
  })
}

export type RecentlyClosedTerminalTabsSlice = {
  /** Newest-first snapshots of user-closed terminal tabs, per worktree. */
  recentlyClosedTerminalTabsByWorktree: Record<string, ClosedTerminalTabSnapshot[]>
  /** Reopens the newest, or the one given. */
  reopenClosedTerminalTab: (worktreeId: string, closed?: ClosedTerminalTabSnapshot) => boolean
}

export const createRecentlyClosedTerminalTabsSlice: StateCreator<
  AppState,
  [],
  [],
  RecentlyClosedTerminalTabsSlice
> = (set, get) => ({
  recentlyClosedTerminalTabsByWorktree: {},

  reopenClosedTerminalTab: (worktreeId, closed) => {
    // Skip local reopen for runtime-owned terminals: phantom shells race host snapshots; dispatcher falls through to browser/editor. Direct import avoids store cycle. Local/SSH are supported; remote terminal reopen remains deferred.
    const owner = runtimeEnvironmentIdForWorkspaceOwner(get(), { workspaceId: worktreeId })
    // Why: a twin's reopen would spawn a local shell for a tab that may have lived on the other host.
    if (owner.kind === 'ambiguous' || owner.environmentId?.trim()) {
      return false
    }
    // Atomically pop inside set or rapid reopen gestures restore the same snapshot twice.
    let snapshot: ClosedTerminalTabSnapshot | undefined
    set((s) => {
      const stack = s.recentlyClosedTerminalTabsByWorktree[worktreeId] ?? []
      snapshot = closed ? stack.find((entry) => entry === closed) : stack[0]
      if (!snapshot) {
        return s
      }
      return {
        recentlyClosedTerminalTabsByWorktree: {
          ...s.recentlyClosedTerminalTabsByWorktree,
          [worktreeId]: stack.filter((entry) => entry !== snapshot)
        }
      }
    })
    if (!snapshot) {
      return false
    }

    const needsImmediateMutation = Boolean(
      snapshot.customTitle || snapshot.color || snapshot.position
    )
    const tab = get().createTab(worktreeId, snapshot.position?.groupId, snapshot.shellOverride, {
      ...(snapshot.startupCwd ? { startupCwd: snapshot.startupCwd } : {}),
      ...(needsImmediateMutation ? { drawLocally: true } : {}),
      activate: true
    })
    if (snapshot.customTitle) {
      get().setTabCustomTitle(tab.id, snapshot.customTitle)
    }
    if (snapshot.color) {
      get().setTabColor(tab.id, snapshot.color)
    }
    get().setActiveTabType('terminal', worktreeId)
    restoreRecentlyClosedTabPosition(get, worktreeId, tab.id, snapshot.position)
    return true
  }
})
