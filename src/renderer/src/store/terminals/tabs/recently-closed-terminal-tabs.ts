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
import type { TerminalTab } from '#shared/workspace-layout/terminal-tab-types'
import { resolveTerminalTabTitle } from '#shared/workspace-layout/tab-groups/tab-title-resolution'
import { readLiveTerminalTabTitle } from '../../keyed-subscriptions/live-tab-title-store'
import { pushRecentlyClosedTabKind } from '../../slices/tabs/recently-closed-tabs'
import {
  getRecentlyClosedTabPosition,
  restoreRecentlyClosedTabPosition,
  type RecentlyClosedTabPosition
} from '../../slices/tabs/recently-closed-tab-position'

/** Reopen user-closed terminals as fresh shells at original cwd, never old PTYs, scrollback or agent sessions (Ghostty semantics). */
export type ClosedTerminalTabSnapshot = {
  sourceTabId: string
  title: string
  closedAt: number
  order?: number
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
    title: resolveTerminalTabTitle(
      { ...tab, title: readLiveTerminalTabTitle(tab.id, tab.title) },
      state.settings?.tabAutoGenerateTitle === true,
      tab.title
    ),
    closedAt: Date.now(),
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
  const history = pushRecentlyClosedTabKind(
    state.recentlyClosedTabKindsByWorktree,
    worktreeId,
    'terminal',
    1,
    snapshot.sourceHostId
  )
  const stack = state.recentlyClosedTerminalTabsByWorktree?.[worktreeId] ?? []
  return {
    recentlyClosedTerminalTabsByWorktree: {
      ...state.recentlyClosedTerminalTabsByWorktree,
      [worktreeId]: [{ ...snapshot, order: history[worktreeId][0].order }, ...stack].slice(
        0,
        MAX_RECENT_CLOSED_TERMINAL_TABS
      )
    },
    recentlyClosedTabKindsByWorktree: history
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
  reopenClosedTerminalTab: (worktreeId: string, order: number) => boolean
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

  reopenClosedTerminalTab: (worktreeId, order) => {
    const state = get()
    const owner = runtimeEnvironmentIdForWorkspaceOwner(state, { workspaceId: worktreeId })
    const entries = state.recentlyClosedTabKindsByWorktree[worktreeId]
    const index =
      entries?.findIndex((entry) => entry.kind === 'terminal' && entry.order === order) ?? -1
    if (index < 0) {
      return false
    }
    const stack = state.recentlyClosedTerminalTabsByWorktree[worktreeId] ?? []
    const slot = stack.findIndex((item) => item.order === order)
    const snapshot = stack[slot]
    // A drained stack or unsupported server must retire the same close from both histories.
    set({
      recentlyClosedTabKindsByWorktree: {
        ...state.recentlyClosedTabKindsByWorktree,
        [worktreeId]: entries.toSpliced(index, 1)
      },
      ...(snapshot
        ? {
            recentlyClosedTerminalTabsByWorktree: {
              ...state.recentlyClosedTerminalTabsByWorktree,
              [worktreeId]: stack.toSpliced(slot, 1)
            }
          }
        : {})
    })
    if (
      !snapshot ||
      owner.kind === 'ambiguous' ||
      owner.environmentId?.trim() ||
      (snapshot.sourceHostId &&
        snapshot.sourceHostId !== getKnownExecutionHostIdForWorktree(state, worktreeId))
    ) {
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
