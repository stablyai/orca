import { readChatOpenView } from '@/lib/agent-session/open/chat-open-still-wanted'
import type { AppState } from '@/store/types'
import type { PluginChatWorkspace } from './plugin-chat-workspace'

// Inventory can hydrate a tab after its group already selected it.
function selectedTabId(state: AppState): string | null {
  const id = state.activeWorktreeId
  if (!id) {
    return null
  }
  const groups = state.groupsByWorktree?.[id]
  const groupId = state.activeGroupIdByWorktree?.[id] ?? groups?.[0]?.id
  return groups?.find((group) => group.id === groupId)?.activeTabId ?? null
}

export function pluginChatOpenWasSuperseded(
  initial: AppState,
  workspace: PluginChatWorkspace,
  sessionId: string
): (state: AppState, previous?: AppState, inventoryPatch?: boolean) => boolean {
  return (state, previous = initial, inventoryPatch = false) =>
    state.activeView !== initial.activeView ||
    state.activeWorkspaceExecutionHostId !== initial.activeWorkspaceExecutionHostId ||
    state.activeWorktreeId !== initial.activeWorktreeId ||
    (!inventoryPatch &&
      selectedTabId(state) !== selectedTabId(previous) &&
      (state.activeWorktreeId !== workspace.id ||
        state.activeWorkspaceExecutionHostId !== workspace.hostId ||
        readChatOpenView(state).focusedSessionId !== sessionId))
}
