import { clientRunsWorkspace } from '@/lib/workspace/ownership/resolve-owner'
import type { WorktreeOperationRouteState } from '@/lib/workspace/ownership/worktree-operation-route'
import type { ClosedTerminalTabSnapshot } from '@/store/terminals/tabs/recently-closed-terminal-tabs'
import type { AppState } from '../../types'
import type { ClosedBrowserWorkspaceSnapshot } from '../browser/browser-slice-contract'
import { isSameEditorOwner } from '../editor/file-ids/editor-file-ids'
import { workspaceEditorFiles } from '../editor/tabs/workspace-editor-files'
import type { ClosedEditorTabSnapshot } from '../editor/types/open-file'
import type { ClosedChatTabSnapshot } from './recently-closed-chat-tabs'

export type RecentlyClosedTab =
  | { kind: 'chat'; closed: ClosedChatTabSnapshot }
  | { kind: 'terminal'; closed: ClosedTerminalTabSnapshot }
  | { kind: 'browser'; closed: ClosedBrowserWorkspaceSnapshot }
  | { kind: 'editor'; closed: ClosedEditorTabSnapshot }

type RecentlyClosedTabListState = Pick<
  AppState,
  | 'recentlyClosedChatTabsByWorktree'
  | 'recentlyClosedTerminalTabsByWorktree'
  | 'recentlyClosedBrowserTabsByWorktree'
  | 'recentlyClosedEditorTabsByWorktree'
  | 'unifiedTabsByWorktree'
  | 'openFiles'
> &
  WorktreeOperationRouteState

const MAX_LISTED_CLOSED_TABS = 10

/** Newest-first closed tabs to pick from, without those that are open again. */
export function listRecentlyClosedTabs(
  state: RecentlyClosedTabListState,
  worktreeId: string
): RecentlyClosedTab[] {
  const open = new Set((state.unifiedTabsByWorktree[worktreeId] ?? []).map((tab) => tab.entityId))
  // The stacks can repeat a chat or file that was closed more than once.
  const isNew = (id: string | undefined): boolean => {
    if (id === undefined) {
      return true
    }
    if (open.has(id)) {
      return false
    }
    open.add(id)
    return true
  }
  const tabs: RecentlyClosedTab[] = (state.recentlyClosedChatTabsByWorktree[worktreeId] ?? [])
    .filter((closed) => isNew(closed.sessionId))
    .map((closed) => ({ kind: 'chat', closed }))
  // A paired server keeps its own closed tabs and reopens only the newest, so none can be picked here.
  if (clientRunsWorkspace(state, worktreeId)) {
    for (const closed of state.recentlyClosedTerminalTabsByWorktree[worktreeId] ?? []) {
      tabs.push({ kind: 'terminal', closed })
    }
    for (const closed of state.recentlyClosedBrowserTabsByWorktree[worktreeId] ?? []) {
      tabs.push({ kind: 'browser', closed })
    }
    const openFiles = workspaceEditorFiles(
      state.openFiles,
      state.unifiedTabsByWorktree[worktreeId]
    ).filter((file) => file.mode === 'edit')
    for (const closed of state.recentlyClosedEditorTabsByWorktree[worktreeId] ?? []) {
      // A file also open in another workspace comes back under a different id.
      const isOpen =
        closed.mode === 'edit' &&
        openFiles.some(
          (file) =>
            file.filePath === closed.filePath &&
            isSameEditorOwner(file, closed.worktreeId, closed.runtimeEnvironmentId)
        )
      if (!isOpen && isNew(closed.reopenId)) {
        tabs.push({ kind: 'editor', closed })
      }
    }
  }
  return tabs
    .toSorted((a, b) => b.closed.closedAt - a.closed.closedAt)
    .slice(0, MAX_LISTED_CLOSED_TABS)
}
