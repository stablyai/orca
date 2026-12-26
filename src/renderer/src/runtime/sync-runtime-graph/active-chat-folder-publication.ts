import type { AppState } from '@/store/types'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import {
  resolveNativeChatSessionFolder,
  resolveNativeChatTabDirectory
} from '@/components/native-chat/pane/routing/native-chat-tab-directory'
import { ownWorkspaceEntries } from '@/lib/workspace/ownership/own-workspace-entries'

type SelectedChat = { tabId: string; executionHostId?: ExecutionHostId }

function selectedChats(state: AppState): [string, SelectedChat][] {
  const chats: [string, SelectedChat][] = []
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
    if (tab) {
      chats.push([worktreeId, { tabId: tab.id, executionHostId: tab.executionHostId }])
    }
  }
  return chats
}

/** The launch folder of each workspace's selected native chat; unresolved ones are left out. */
export function activeChatFoldersByWorkspace(state: AppState): Record<string, string> {
  const folders: Record<string, string> = {}
  for (const [worktreeId, { tabId, executionHostId }] of selectedChats(state)) {
    const folder =
      resolveNativeChatSessionFolder(state, tabId, worktreeId) ??
      resolveNativeChatTabDirectory(state, tabId, worktreeId, executionHostId)
    if (folder) {
      folders[worktreeId] = folder
    }
  }
  return folders
}

/** The runtime host stamped on each workspace's selected native chat; older tabs have none. */
export function activeChatHostsByWorkspace(state: AppState): Record<string, ExecutionHostId> {
  const hosts: Record<string, ExecutionHostId> = {}
  for (const [worktreeId, { executionHostId }] of selectedChats(state)) {
    if (executionHostId) {
      hosts[worktreeId] = executionHostId
    }
  }
  return hosts
}
