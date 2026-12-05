import { useAppStore } from '@/store'
import { activateAndRevealWorkspace } from '@/lib/workspace/activation/worktree-activation'
import { getActiveSidebarWorkspaceId } from '../../../../../shared/workspace/identity/workspace-scope'
import {
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import type { ShownNativeChatSurfaceEntry } from '../pane/routing/native-chat-surface-slots'
import { selectedWorkspaceChat, useWorkspaceChatSplitStore } from './workspace-chat-split'

export function startWorkspaceChatSplit(worktreeId: string, owner: ExecutionHostId): void {
  const state = useAppStore.getState()
  const activeId = getActiveSidebarWorkspaceId(state.activeWorkspaceKey, state.activeWorktreeId)
  if (
    !activeId ||
    activeId === worktreeId ||
    state.activeView !== 'terminal' ||
    state.activePendingCreationId
  ) {
    return
  }
  const first = selectedWorkspaceChat(state, activeId)
  const second = selectedWorkspaceChat(state, worktreeId)
  if (first && second && second.owner === owner) {
    useWorkspaceChatSplitStore.setState({
      split: { panes: [first, second], direction: 'horizontal' }
    })
  }
}

export function focusWorkspaceChatSplitPane(entry: ShownNativeChatSurfaceEntry): void {
  const state = useAppStore.getState()
  const current = selectedWorkspaceChat(state, entry.worktreeId)
  if (current?.tabId !== entry.tab.id || current.owner !== entry.owner) {
    useWorkspaceChatSplitStore.setState({ split: null })
    return
  }
  const activeId = getActiveSidebarWorkspaceId(state.activeWorkspaceKey, state.activeWorktreeId)
  if (activeId !== entry.worktreeId || state.activeWorkspaceExecutionHostId !== entry.owner) {
    const host = parseExecutionHostId(entry.owner)
    if (!host) {
      return
    }
    const activated = activateAndRevealWorkspace(entry.worktreeId, {
      executionHostId: host.id,
      providesInitialSurface: true,
      revealInSidebar: false
    })
    if (!activated) {
      useWorkspaceChatSplitStore.setState({ split: null })
      return
    }
  }
  useAppStore.getState().focusGroup(entry.worktreeId, entry.groupId)
}
