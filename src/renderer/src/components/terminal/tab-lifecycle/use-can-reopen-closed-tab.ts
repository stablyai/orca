import { runtimeEnvironmentIdUnlessTwin } from '@/lib/workspace/ownership/resolve-owner'
import type { WorktreeRuntimeOwnerState } from '@/lib/workspace/ownership/worktree-runtime-owner-state'
import {
  ACTIVE_OWNER_FIELDS,
  OWNER_FIELDS
} from '@/runtime/sync-runtime-graph/catalog-owner-equality'
import { findChatTabOnHost } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import type { AppState } from '@/store/types'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import {
  closedTabServer,
  lastWorkspaceInHistory,
  listedWorkspace,
  reopensAcrossWorkspaces
} from './reopen-closed-workspace-tab'

type ReopenState = WorktreeRuntimeOwnerState &
  Pick<
    AppState,
    | 'recentlyClosedTabKindsByWorktree'
    | 'recentlyClosedTerminalTabsByWorktree'
    | 'recentlyClosedBrowserTabsByWorktree'
    | 'recentlyClosedEditorTabsByWorktree'
    | 'recentlyClosedChatTabsByWorktree'
    | 'unifiedTabsByWorktree'
  >

function canReopenIn(state: ReopenState, worktreeId: string): boolean {
  // A paired server keeps its own closed tabs, which this window cannot see.
  if (runtimeEnvironmentIdUnlessTwin(state, worktreeId)) {
    return true
  }
  const entries = state.recentlyClosedTabKindsByWorktree[worktreeId] ?? []
  let chatIndex = 0
  // Entries can outlive their snapshots, so each needs one behind it.
  return entries.some(({ kind, order, hostId }) => {
    if (kind === 'chat') {
      const chat = state.recentlyClosedChatTabsByWorktree[worktreeId]?.[chatIndex++]
      // Session History, or a host that refused the close, may have brought it back already.
      return Boolean(
        chat && !findChatTabOnHost(state, worktreeId, chat.sessionId, chat.executionHostId)
      )
    }
    if (closedTabServer(state, worktreeId, hostId) === undefined) {
      return false
    }
    switch (kind) {
      case 'terminal':
        return Boolean(
          state.recentlyClosedTerminalTabsByWorktree[worktreeId]?.some((tab) => tab.order === order)
        )
      case 'browser':
        return Boolean(state.recentlyClosedBrowserTabsByWorktree[worktreeId]?.length)
      case 'editor':
        return Boolean(state.recentlyClosedEditorTabsByWorktree[worktreeId]?.length)
    }
  })
}

/** For the pages shown with no workspace open: asks about the workspace that was left. */
export function useCanReopenLastClosedTab(): boolean {
  const leftWorktreeId = useAppStoreFields(
    ['worktreeNavHistory', 'worktreeNavHistoryIndex', 'folderWorkspaces', 'worktreesByRepo'],
    lastWorkspaceInHistory
  )
  return useCanReopenClosedTab(leftWorktreeId)
}

export function useCanReopenClosedTab(worktreeId: string | null): boolean {
  return useAppStoreFields(
    [
      ...OWNER_FIELDS,
      ...ACTIVE_OWNER_FIELDS,
      'recentlyClosedTabKindsByWorktree',
      'recentlyClosedTerminalTabsByWorktree',
      'recentlyClosedBrowserTabsByWorktree',
      'recentlyClosedEditorTabsByWorktree',
      'recentlyClosedChatTabsByWorktree',
      'unifiedTabsByWorktree'
    ],
    (s) =>
      (worktreeId !== null && canReopenIn(s, worktreeId)) ||
      (reopensAcrossWorkspaces(s.settings, worktreeId) &&
        Object.keys(s.recentlyClosedTabKindsByWorktree).some(
          (id) =>
            Boolean(s.recentlyClosedTabKindsByWorktree[id]?.length) &&
            listedWorkspace(s, id) &&
            canReopenIn(s, id)
        ))
  )
}
