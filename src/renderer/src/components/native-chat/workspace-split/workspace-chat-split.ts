import { create } from 'zustand'
import {
  getWindowOwnershipSnapshot,
  isTabOwnedByThisWindow
} from '@/lib/workspace/ownership/window-ownership-client'
import { findIndexedWorktreeOwnerForHost } from '@/lib/workspace/ownership/worktree-runtime-owner-index'
import type { AppState } from '@/store/types'
import { selectActiveTabForWorktree } from '@/store/slices/tabs/active-tab-selection'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import {
  SEAM_TAB_MAP_FIELDS,
  SEAM_WORKSPACE_RECORD_FIELDS
} from '@/store/workspace-layout/seam-record-fields'
import {
  sameStructuredAgentSessionOwnerInputs,
  snapshotStructuredAgentSessionOwnerInputs,
  structuredAgentSessionOwnerForTab,
  structuredAgentSessionTargetForHost
} from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import {
  workspaceOwnerKeys,
  type WorktreeRuntimeOwnerState
} from '@/lib/workspace/ownership/worktree-runtime-owner-state'
import { getActiveSidebarWorkspaceId } from '../../../../../shared/workspace/identity/workspace-scope'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { ShownNativeChatSurfaceEntry } from '../pane/routing/native-chat-surface-slots'

export type WorkspaceChatSplitPane = {
  worktreeId: string
  tabId: string
  owner: ExecutionHostId
}

export type WorkspaceChatSplit = {
  panes: readonly WorkspaceChatSplitPane[]
  layout: 'horizontal' | 'vertical' | 'grid'
}

export const useWorkspaceChatSplitStore = create<{ split: WorkspaceChatSplit | null }>()(() => ({
  split: null
}))

export const workspaceChatSplitKeys = [
  ...workspaceOwnerKeys,
  'activeWorkspaceKey',
  'activeView',
  'activePendingCreationId',
  SEAM_TAB_MAP_FIELDS[1],
  SEAM_WORKSPACE_RECORD_FIELDS[0],
  SEAM_WORKSPACE_RECORD_FIELDS[2]
] as const

type WorkspaceChatSplitState = Pick<AppState, (typeof workspaceChatSplitKeys)[number]>

export function workspaceChatMatchesHost(
  state: WorkspaceChatSplitState,
  chat: WorkspaceChatSplitPane | null | undefined,
  host: ExecutionHostId | null
): boolean {
  if (!chat || !host) {
    return false
  }
  if (chat.owner === host) {
    return true
  }
  const rows = selectWorktreesByRepo(state)
  const owner = findIndexedWorktreeOwnerForHost(rows, chat.worktreeId, chat.owner)
  return owner !== null && owner === findIndexedWorktreeOwnerForHost(rows, chat.worktreeId, host)
}

export function selectedWorkspaceChat(
  state: WorkspaceChatSplitState,
  worktreeId: string,
  ownership = getWindowOwnershipSnapshot()
): WorkspaceChatSplitPane | null {
  const tab = selectActiveTabForWorktree(state, worktreeId)
  if (
    tab?.contentType !== 'agent-session' ||
    !tab.agentSessionAgent ||
    tab.worktreeId !== worktreeId ||
    tab.groupId !== state.activeGroupIdByWorktree[worktreeId]
  ) {
    return null
  }
  const owner = structuredAgentSessionOwnerForTab(state, tab)
  if (
    !owner ||
    !structuredAgentSessionTargetForHost(owner) ||
    !isTabOwnedByThisWindow(worktreeId, tab.id, owner, ownership)
  ) {
    return null
  }
  const chat = { worktreeId, tabId: tab.id, owner }
  if (
    state.activeWorkspaceExecutionHostId &&
    getActiveSidebarWorkspaceId(state.activeWorkspaceKey, state.activeWorktreeId) === worktreeId &&
    !workspaceChatMatchesHost(state, chat, state.activeWorkspaceExecutionHostId)
  ) {
    return null
  }
  return chat
}

export function createWorkspaceChatSplitSelector(
  split: WorkspaceChatSplit | null,
  ownership = getWindowOwnershipSnapshot()
) {
  let inputs: unknown[] | undefined
  let ownerInputs: WorktreeRuntimeOwnerState | null = null
  let entries: readonly ShownNativeChatSurfaceEntry[] | null = null
  return (state: WorkspaceChatSplitState): readonly ShownNativeChatSurfaceEntry[] | null => {
    if (!split || split.panes.length < 2) {
      return null
    }
    const activeId = getActiveSidebarWorkspaceId(state.activeWorkspaceKey, state.activeWorktreeId)
    const activePane = split.panes.find((pane) => pane.worktreeId === activeId)
    if (
      state.activeView !== 'terminal' ||
      state.activePendingCreationId ||
      !activePane ||
      (state.activeWorkspaceExecutionHostId &&
        !workspaceChatMatchesHost(state, activePane, state.activeWorkspaceExecutionHostId))
    ) {
      return null
    }
    const nextInputs = [
      activeId,
      ...split.panes.flatMap(({ worktreeId }) => [
        state.unifiedTabsByWorktree[worktreeId],
        state.groupsByWorktree[worktreeId],
        state.activeGroupIdByWorktree[worktreeId]
      ])
    ]
    if (
      inputs &&
      nextInputs.every((input, index) => input === inputs?.[index]) &&
      ownerInputs &&
      sameStructuredAgentSessionOwnerInputs(ownerInputs, state)
    ) {
      return entries
    }
    inputs = nextInputs
    ownerInputs = snapshotStructuredAgentSessionOwnerInputs(state)
    const next: ShownNativeChatSurfaceEntry[] = []
    for (const pane of split.panes) {
      const tab = selectActiveTabForWorktree(state, pane.worktreeId)
      if (
        tab?.id !== pane.tabId ||
        tab.worktreeId !== pane.worktreeId ||
        tab.groupId !== state.activeGroupIdByWorktree[pane.worktreeId] ||
        tab.contentType !== 'agent-session' ||
        !tab.agentSessionAgent ||
        structuredAgentSessionOwnerForTab(state, tab) !== pane.owner ||
        !isTabOwnedByThisWindow(pane.worktreeId, pane.tabId, pane.owner, ownership) ||
        !structuredAgentSessionTargetForHost(pane.owner)
      ) {
        entries = null
        return entries
      }
      next.push({
        worktreeId: pane.worktreeId,
        tab: { ...tab, contentType: 'agent-session', agentSessionAgent: tab.agentSessionAgent },
        groupId: tab.groupId,
        anchorGroupId: `workspace-chat-split:${JSON.stringify([pane.owner, pane.worktreeId, pane.tabId])}`,
        owner: pane.owner,
        isActive: true,
        isFocusedGroup: activeId === pane.worktreeId,
        preparingHandoff: false,
        hasSplitGroups: true,
        handoffId: null
      })
    }
    entries = next
    return entries
  }
}
