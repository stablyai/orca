import { useAppStore } from '@/store'
import { appStoreActions } from '@/store/actions'
import { activateAndRevealWorkspace } from '@/lib/workspace/activation/worktree-activation'
import { getActiveSidebarWorkspaceId } from '../../../../../shared/workspace/identity/workspace-scope'
import {
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import type { ShownNativeChatSurfaceEntry } from '../pane/routing/native-chat-surface-slots'
import {
  createWorkspaceChatSplitSelector,
  selectedWorkspaceChat,
  useWorkspaceChatSplitStore
} from './workspace-chat-split'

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
    const { split } = useWorkspaceChatSplitStore.getState()
    if (split && createWorkspaceChatSplitSelector(split)(state)) {
      if (split.panes.some((pane) => pane.worktreeId === worktreeId)) {
        return
      }
      useWorkspaceChatSplitStore.setState({
        split: {
          panes: [...split.panes, second],
          layout: split.panes.length === 2 ? 'grid' : split.layout
        }
      })
      return
    }
    useWorkspaceChatSplitStore.setState({
      split: { panes: [first, second], layout: 'horizontal' }
    })
  }
}

export function removeWorkspaceChatSplitPane(
  entry: ShownNativeChatSurfaceEntry
): ShownNativeChatSurfaceEntry | undefined {
  const { split } = useWorkspaceChatSplitStore.getState()
  const entries = createWorkspaceChatSplitSelector(split)(useAppStore.getState())
  const index = entries?.findIndex((pane) => pane.anchorGroupId === entry.anchorGroupId) ?? -1
  if (!split || !entries || index < 0) {
    return
  }
  const remaining = entries.filter((_, paneIndex) => paneIndex !== index)
  const neighbor = remaining[Math.min(index, remaining.length - 1)]!
  const removingActive = entries[index]!.isFocusedGroup
  if (removingActive) {
    const candidates = [...remaining.slice(index), ...remaining.slice(0, index).toReversed()]
    const activated = candidates.some(
      (pane) =>
        useWorkspaceChatSplitStore.getState().split === split && focusWorkspaceChatSplitPane(pane)
    )
    if (!activated || useWorkspaceChatSplitStore.getState().split !== split) {
      return
    }
  }
  useWorkspaceChatSplitStore.setState({
    split:
      remaining.length > 1
        ? { layout: split.layout, panes: split.panes.filter((_, paneIndex) => paneIndex !== index) }
        : null
  })
  // Switching workspaces already focuses its composer.
  return removingActive ? undefined : neighbor
}

export function focusWorkspaceChatSplitPane(entry: ShownNativeChatSurfaceEntry): boolean {
  const state = useAppStore.getState()
  const current = selectedWorkspaceChat(state, entry.worktreeId)
  if (
    current?.tabId !== entry.tab.id ||
    current.owner !== entry.owner ||
    current.groupId !== entry.groupId
  ) {
    return false
  }
  const activeId = getActiveSidebarWorkspaceId(state.activeWorkspaceKey, state.activeWorktreeId)
  if (activeId !== entry.worktreeId || state.activeWorkspaceExecutionHostId !== entry.owner) {
    const host = parseExecutionHostId(entry.owner)
    if (!host) {
      return false
    }
    const activated = activateAndRevealWorkspace(entry.worktreeId, {
      executionHostId: host.id,
      providesInitialSurface: true,
      revealInSidebar: false
    })
    if (!activated) {
      return false
    }
  }
  appStoreActions.focusGroup(entry.worktreeId, entry.groupId)
  return true
}
