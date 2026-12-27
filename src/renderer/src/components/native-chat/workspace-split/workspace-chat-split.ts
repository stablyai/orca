import { create } from 'zustand'
import {
  getWindowOwnershipSnapshot,
  isTabOwnedByThisWindow
} from '@/lib/workspace/ownership/window-ownership-client'
import { findPendingWorktreeCreationId } from '@/lib/workspace/creation/pending-worktree-creation'
import { isExecutionHostForWorktree } from '@/lib/workspace/ownership/qualified-worktree-execution-owner'
import type { AppState } from '@/store/types'
import { selectActiveTabForWorktree } from '@/store/slices/tabs/active-tab-selection'
import {
  sameStructuredAgentSessionOwnerInputs,
  snapshotStructuredAgentSessionOwnerInputs,
  structuredAgentSessionOwnerForTab,
  structuredAgentSessionTargetForHost
} from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import {
  SEAM_TAB_MAP_FIELDS,
  SEAM_WORKSPACE_RECORD_FIELDS
} from '@/store/workspace-layout/seam-record-fields'
import {
  workspaceOwnerKeys,
  type WorktreeRuntimeOwnerState
} from '@/lib/workspace/ownership/worktree-runtime-owner-state'
import { getActiveSidebarWorkspaceId } from '#shared/workspace/identity/workspace-scope'
import {
  shareIdOfSharedHostId,
  unscopeSharedFolderWorkspaceKey
} from '#shared/workspace/identity/shared-folder-workspace-id'
import {
  getWorktreeExecutionHostId,
  parseExecutionHostId,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import type { Worktree } from '#shared/worktree/types'
import type { Repo } from '#shared/repository/repo-types'
import type { ShownNativeChatSurfaceEntry } from '../pane/routing/native-chat-surface-slots'

export const workspaceChatSplitFields = [
  ...workspaceOwnerKeys,
  'activeWorkspaceKey',
  'activeView',
  'activePendingCreationId',
  'pendingWorktreeCreations',
  SEAM_TAB_MAP_FIELDS[1],
  SEAM_WORKSPACE_RECORD_FIELDS[0],
  SEAM_WORKSPACE_RECORD_FIELDS[2]
] as const

type SplitState = Pick<AppState, (typeof workspaceChatSplitFields)[number]>

export type WorkspaceChatSplitPane = {
  worktreeId: string
  tabId: string
  groupId: string
  owner: ExecutionHostId
}

export type WorkspaceChatSplit = {
  panes: readonly WorkspaceChatSplitPane[]
  layout: 'horizontal' | 'vertical' | 'grid'
  expanded?: boolean
  dividers?: Partial<Record<'columns' | 'rows', readonly number[]>>
}

export function chatGridSize(layout: WorkspaceChatSplit['layout'], count: number) {
  const columns =
    layout === 'horizontal' ? count : layout === 'vertical' ? 1 : Math.ceil(Math.sqrt(count))
  return { columns, rows: Math.ceil(count / columns) }
}

export const useWorkspaceChatSplitStore = create<{ split: WorkspaceChatSplit | null }>()(() => ({
  split: null
}))

export function workspaceChatSplitOwner(
  worktree: Pick<Worktree, 'hostId' | 'runtimeOwnerEnvironmentId'>,
  repo: Pick<Repo, 'connectionId' | 'executionHostId'> | undefined
): ExecutionHostId {
  // Paired servers can share an SSH filesystem. The chat belongs to the server that launched it.
  const runtime = worktree.runtimeOwnerEnvironmentId?.trim()
  return runtime ? toRuntimeExecutionHostId(runtime) : getWorktreeExecutionHostId(worktree, repo)
}

function matchesActiveHost(state: SplitState, worktreeId: string, owner: ExecutionHostId): boolean {
  const activeHost = state.activeWorkspaceExecutionHostId
  if (!activeHost || activeHost === owner) {
    return true
  }
  // Sidebar shortcuts carry the SSH row's host. A shared SSH target alone cannot identify a server.
  return (
    parseExecutionHostId(activeHost)?.kind === 'ssh' &&
    parseExecutionHostId(owner)?.kind === 'runtime' &&
    isExecutionHostForWorktree(state, worktreeId, owner, activeHost)
  )
}

function canSplitChat(state: SplitState, worktreeId: string, owner: ExecutionHostId): boolean {
  return (
    !shareIdOfSharedHostId(owner) &&
    unscopeSharedFolderWorkspaceKey(worktreeId) === worktreeId &&
    !!structuredAgentSessionTargetForHost(owner) &&
    findPendingWorktreeCreationId(state.pendingWorktreeCreations, worktreeId, owner) === null
  )
}

export function selectedWorkspaceChat(
  state: SplitState,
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
  return owner &&
    (getActiveSidebarWorkspaceId(state.activeWorkspaceKey, state.activeWorktreeId) !== worktreeId ||
      matchesActiveHost(state, worktreeId, owner)) &&
    canSplitChat(state, worktreeId, owner) &&
    isTabOwnedByThisWindow(worktreeId, tab.id, owner, ownership)
    ? { worktreeId, tabId: tab.id, groupId: tab.groupId, owner }
    : null
}

export function createWorkspaceChatSplitSelector(
  split: WorkspaceChatSplit | null,
  ownership = getWindowOwnershipSnapshot()
) {
  let inputs: unknown[] | undefined
  let ownerInputs: WorktreeRuntimeOwnerState | null = null
  let entries: readonly ShownNativeChatSurfaceEntry[] | null = null
  return (state: SplitState): readonly ShownNativeChatSurfaceEntry[] | null => {
    if (!split || split.panes.length < 2) {
      return null
    }
    const activeId = getActiveSidebarWorkspaceId(state.activeWorkspaceKey, state.activeWorktreeId)
    const activePane = split.panes.find((pane) => pane.worktreeId === activeId)
    if (
      state.activeView !== 'terminal' ||
      state.activePendingCreationId ||
      !activePane ||
      !matchesActiveHost(state, activePane.worktreeId, activePane.owner)
    ) {
      return null
    }
    const nextInputs = [
      activeId,
      state.pendingWorktreeCreations,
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
        tab.groupId !== pane.groupId ||
        tab.groupId !== state.activeGroupIdByWorktree[pane.worktreeId] ||
        tab.contentType !== 'agent-session' ||
        !tab.agentSessionAgent ||
        structuredAgentSessionOwnerForTab(state, tab) !== pane.owner ||
        !isTabOwnedByThisWindow(pane.worktreeId, pane.tabId, pane.owner, ownership) ||
        !canSplitChat(state, pane.worktreeId, pane.owner)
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
        isActive: !split.expanded || activeId === pane.worktreeId,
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
