import { readChatOpenView } from '@/lib/agent-session/open/chat-open-still-wanted'
import { onPendingChatOpenCancellation } from '@/lib/agent-session/open/chat-open-intent'
import { onWorkspaceActivation } from '@/lib/workspace/activation/workspace-activation-signal'
import { applyingSessionTabInventory } from '@/runtime/web-session-tabs-sync/snapshots/inventory-patch'
import { useAppStore } from '@/store'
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

export function watchPluginChatOpen(workspace: PluginChatWorkspace, sessionId: string) {
  const controller = new AbortController()
  const cancel = () => controller.abort()
  let navigating = false
  let superseded = pluginChatOpenWasSuperseded(useAppStore.getState(), workspace, sessionId)
  const stopWatching = useAppStore.subscribe((state, previous) => {
    if (!navigating && superseded(state, previous, applyingSessionTabInventory())) {
      cancel()
    }
  })
  const stopWatchingActivation = onWorkspaceActivation(() => {
    if (!navigating) {
      cancel()
    }
  })
  const stopWatchingTabSelection = onPendingChatOpenCancellation(cancel)
  return {
    signal: controller.signal,
    cancel,
    navigate<T>(action: () => T): T {
      navigating = true
      try {
        return action()
      } finally {
        superseded = pluginChatOpenWasSuperseded(useAppStore.getState(), workspace, sessionId)
        navigating = false
      }
    },
    stop() {
      stopWatching()
      stopWatchingActivation()
      stopWatchingTabSelection()
    }
  }
}
