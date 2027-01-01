import { isEditorTabContentType } from '@/store/slices/editor/tabs/editor-tab-content-type'
import { ownWorkspaceEntries } from '../ownership/own-workspace-entries'
import type { WorkspaceSessionSnapshot } from './workspace-session'

type HostBrowseSnapshotFields = Pick<
  WorkspaceSessionSnapshot,
  'activeFileIdByWorktree' | 'groupsByWorktree' | 'openFiles' | 'unifiedTabsByWorktree'
>

/** Explorer Host files are session-only: every session write starts from a snapshot without them and their tabs. */
export function withoutHostBrowseTabs<T extends HostBrowseSnapshotFields>(snapshot: T): T {
  const openFiles = snapshot.openFiles.filter((file) => file.hostBrowse !== true)
  if (openFiles.length === snapshot.openFiles.length) {
    return snapshot
  }
  const hostFileIds = new Set(
    snapshot.openFiles.filter((file) => file.hostBrowse === true).map((file) => file.id)
  )
  // Workspaces without a Host tab keep their live arrays: the saved-tab cache is keyed by them.
  const unifiedTabsByWorktree = { ...snapshot.unifiedTabsByWorktree }
  const groupsByWorktree = { ...snapshot.groupsByWorktree }
  for (const [worktreeId, tabs] of ownWorkspaceEntries(snapshot.unifiedTabsByWorktree)) {
    const hostTabIds = new Set(
      tabs
        .filter((tab) => isEditorTabContentType(tab.contentType) && hostFileIds.has(tab.entityId))
        .map((tab) => tab.id)
    )
    if (hostTabIds.size === 0) {
      continue
    }
    const isSaved = (tabId: string): boolean => !hostTabIds.has(tabId)
    unifiedTabsByWorktree[worktreeId] = tabs.filter((tab) => isSaved(tab.id))
    // A web save keeps group places it has no tab for, so the Host tabs' places go here.
    groupsByWorktree[worktreeId] = (groupsByWorktree[worktreeId] ?? []).map((group) => {
      const activeTabId = group.activeTabId && isSaved(group.activeTabId) ? group.activeTabId : null
      return {
        ...group,
        activeTabId,
        tabOrder: group.tabOrder.filter(isSaved),
        recentTabIds: group.recentTabIds?.filter(isSaved)
      }
    })
  }
  const activeFileIdByWorktree = Object.fromEntries(
    Object.entries(snapshot.activeFileIdByWorktree).filter(
      ([, fileId]) => !fileId || !hostFileIds.has(fileId)
    )
  )
  return { ...snapshot, openFiles, unifiedTabsByWorktree, groupsByWorktree, activeFileIdByWorktree }
}
