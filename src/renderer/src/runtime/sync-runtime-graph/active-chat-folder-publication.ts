import type { AppState } from '@/store/types'
import {
  resolveNativeChatSessionFolder,
  resolveNativeChatTabDirectory
} from '@/components/native-chat/pane/routing/native-chat-tab-directory'
import { ownWorkspaceEntries } from '@/lib/workspace/ownership/own-workspace-entries'

/** The launch folder of each workspace's selected native chat; unresolved ones are left out. */
export function activeChatFoldersByWorkspace(state: AppState): Record<string, string> {
  const folders: Record<string, string> = {}
  for (const [worktreeId, groups] of ownWorkspaceEntries(state.groupsByWorktree ?? {})) {
    const activeGroupId = state.activeGroupIdByWorktree?.[worktreeId]
    const group = groups.find((candidate) => candidate.id === activeGroupId)
    if (!group?.activeTabId || !group.tabOrder.includes(group.activeTabId)) {
      continue
    }
    const tab = state.unifiedTabsByWorktree?.[worktreeId]?.find(
      (candidate) =>
        candidate.id === group.activeTabId &&
        candidate.groupId === group.id &&
        candidate.worktreeId === worktreeId &&
        candidate.contentType === 'agent-session'
    )
    const folder =
      tab &&
      (resolveNativeChatSessionFolder(state, tab.id, worktreeId) ??
        resolveNativeChatTabDirectory(state, tab.id, worktreeId, tab.executionHostId))
    if (folder) {
      folders[worktreeId] = folder
    }
  }
  return folders
}
