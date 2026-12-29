import type { StateCreator } from 'zustand'
import type { AppState } from '../../types'
import { runtimeEnvironmentIdForWorkspaceOwner } from '@/lib/workspace/ownership/resolve-owner'
import { getKnownExecutionHostIdForWorktree } from '@/lib/workspace/ownership/worktree-runtime-owner'
import {
  UNRESOLVED_OWNER_HOST_ID,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { getPtyExecutionHost } from '#shared/terminal/pty/lifecycle/terminal-execution-host'
import { rebasePathInsideRoot } from '../../../../../shared/file-access/cross-platform-path'
import type { TerminalTab } from '../../../../../shared/workspace-layout/terminal-tab-types'
import { pushRecentlyClosedTabKind } from '../../slices/tabs/recently-closed-tabs'
import {
  getRecentlyClosedTabPosition,
  restoreRecentlyClosedTabPosition,
  type RecentlyClosedTabPosition
} from '../../slices/tabs/recently-closed-tab-position'

/** Reopen user-closed terminals as fresh shells at original cwd, never old PTYs, scrollback or agent sessions (Ghostty semantics). */
export type ClosedTerminalTabSnapshot = {
  sourceTabId: string
  sourceHostId: ExecutionHostId | null
  startupCwd?: string
  shellOverride?: string
  customTitle?: string
  color?: string
  position?: RecentlyClosedTabPosition
}

const MAX_RECENT_CLOSED_TERMINAL_TABS = 10

function closedTerminalHost(
  state: AppState,
  worktreeId: string,
  tab: TerminalTab
): ExecutionHostId | null {
  // A paired PTY can be closed while this window has selected its local twin.
  const ptyHost = getPtyExecutionHost(tab.ptyId)
  if (ptyHost && ptyHost !== 'foreign') {
    return ptyHost
  }
  const row = state.unifiedTabsByWorktree?.[worktreeId]?.find(
    (item) => item.contentType === 'terminal' && (item.entityId === tab.id || item.id === tab.id)
  )
  const host = row?.executionHostId ?? getKnownExecutionHostIdForWorktree(state, worktreeId)
  return ptyHost === 'foreign' && (!host || host === 'local') ? UNRESOLVED_OWNER_HOST_ID : host
}

export function closedTerminalTabSnapshot(
  state: AppState,
  worktreeId: string,
  tab: TerminalTab,
  sourceHostId = closedTerminalHost(state, worktreeId, tab)
): ClosedTerminalTabSnapshot {
  const position = getRecentlyClosedTabPosition(state, worktreeId, tab.id)
  return {
    sourceTabId: tab.id,
    sourceHostId,
    ...(tab.startupCwd ? { startupCwd: tab.startupCwd } : {}),
    ...(tab.shellOverride ? { shellOverride: tab.shellOverride } : {}),
    ...(tab.customTitle ? { customTitle: tab.customTitle } : {}),
    ...(tab.color ? { color: tab.color } : {}),
    ...(position ? { position } : {})
  }
}

export function recordClosedTerminalTabPatch(
  state: Pick<
    AppState,
    'recentlyClosedTerminalTabsByWorktree' | 'recentlyClosedTabKindsByWorktree'
  >,
  worktreeId: string,
  snapshot: ClosedTerminalTabSnapshot
): typeof state {
  return {
    recentlyClosedTerminalTabsByWorktree: pushClosedTerminalTabSnapshot(
      state.recentlyClosedTerminalTabsByWorktree,
      worktreeId,
      snapshot
    ),
    recentlyClosedTabKindsByWorktree: pushRecentlyClosedTabKind(
      state.recentlyClosedTabKindsByWorktree,
      worktreeId,
      'terminal',
      1,
      snapshot.sourceHostId
    )
  }
}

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
  /** For a user close that main carries out, which `closeTab` never sees as the user's. */
  recordClosedTerminalTab: (worktreeId: string, snapshot: ClosedTerminalTabSnapshot) => void
  reopenClosedTerminalTab: (worktreeId: string) => boolean
}

export const createRecentlyClosedTerminalTabsSlice: StateCreator<
  AppState,
  [],
  [],
  RecentlyClosedTerminalTabsSlice
> = (set, get) => ({
  recentlyClosedTerminalTabsByWorktree: {},

  recordClosedTerminalTab: (worktreeId, snapshot) =>
    set((s) => recordClosedTerminalTabPatch(s, worktreeId, snapshot)),

  reopenClosedTerminalTab: (worktreeId) => {
    // Skip local reopen for runtime-owned terminals: phantom shells race host snapshots; dispatcher falls through to browser/editor. Direct import avoids store cycle. Local/SSH are supported; remote terminal reopen remains deferred.
    const owner = runtimeEnvironmentIdForWorkspaceOwner(get(), { workspaceId: worktreeId })
    // Why: a twin's reopen would spawn a local shell for a tab that may have lived on the other host.
    if (owner.kind === 'ambiguous' || owner.environmentId?.trim()) {
      return false
    }
    // Atomically pop inside set or rapid reopen gestures restore the same snapshot twice.
    let snapshot: ClosedTerminalTabSnapshot | undefined
    const host = getKnownExecutionHostIdForWorktree(get(), worktreeId)
    set((s) => {
      const stack = s.recentlyClosedTerminalTabsByWorktree[worktreeId] ?? []
      const index = stack.findIndex((item) => !item.sourceHostId || item.sourceHostId === host)
      snapshot = stack[index]
      if (!snapshot) {
        return s
      }
      return {
        recentlyClosedTerminalTabsByWorktree: {
          ...s.recentlyClosedTerminalTabsByWorktree,
          [worktreeId]: stack.toSpliced(index, 1)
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
