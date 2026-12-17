import { getWorktreeVisitTimestamp } from '@/lib/workspace/activation/worktree-visit-recency'
import { selectWorktreeHostConnectionPhase } from '@/lib/workspace/ownership/worktree-host-connection-phase'
import { getPaletteWorktreeExecutionHostId } from '@/lib/workspace/search/palette-repo-resolution'
import { runtimeHostConnectionStateForEntry } from '@/runtime/hosts/connections/runtime-host-connection-state'
import { readAppRuntimeStatuses } from '@/store/slices/runtime-status/views/app-runtime-status-binding'
import { selectActiveTabForWorktree } from '@/store/slices/tabs/active-tab-selection'
import { structuredAgentSessionTargetForHost } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { isSharedBotHost } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import { getDeleteStateForWorktreeHost } from '@/components/sidebar/workspace-actions/deletion/worktree-delete-state-host-match'
import type { AppState } from '@/store/types'
import { selectWorkspaceByHostTarget } from '@/store/workspaces/selection/workspace-host-target'
import { chatPaneKey } from '../../../../../shared/agent-session/view/chat-pane-address'
import { indexHiddenProjects } from '../../../../../shared/project/catalog/hidden-projects'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import { getActiveSidebarWorkspaceId } from '../../../../../shared/workspace/identity/workspace-scope'
import { hostWorktreeTarget } from '../../../../../shared/worktree/host-qualified-identity'
import type { Worktree } from '../../../../../shared/worktree/types'
import {
  createWorkspaceChatSplitSelector,
  selectedWorkspaceChat,
  type WorkspaceChatSplit,
  type WorkspaceChatSplitPane
} from './workspace-chat-split'

const RECENT_CHAT_LIMIT = 4

function eligibleProject(state: AppState, { worktreeId: id, owner }: WorkspaceChatSplitPane) {
  const row = selectWorkspaceByHostTarget(state, hostWorktreeTarget({ id, hostId: owner }))
  if (
    !row ||
    row.removing ||
    row.isArchived ||
    isSharedBotHost(owner) ||
    getDeleteStateForWorktreeHost(row, state.deleteStateByWorktreeId)?.isDeleting ||
    indexHiddenProjects(state.repos, owner).isRowHidden(row)
  ) {
    return null
  }

  const tab = selectActiveTabForWorktree(state, id)
  if (!tab?.entityId || state.structuredChatSleptAtByPaneKey[chatPaneKey(tab.entityId)] != null) {
    return null
  }

  const target = structuredAgentSessionTargetForHost(owner)
  const statuses = readAppRuntimeStatuses()
  if (
    !target ||
    (target.kind === 'environment' &&
      runtimeHostConnectionStateForEntry(statuses.get(target.environmentId)) !== 'connected')
  ) {
    return null
  }
  const { phase } = selectWorktreeHostConnectionPhase(state, statuses, id, owner)
  return phase === 'local' || phase === 'connected' ? (row.projectId ?? row.repoId) : null
}

export function recentWorkspaceChatSplit(
  state: AppState,
  split: WorkspaceChatSplit | null,
  recent: readonly Worktree[]
): WorkspaceChatSplit | null {
  if (!recent.length || state.activeView !== 'terminal' || state.activePendingCreationId) {
    return null
  }
  if (
    split &&
    (split.panes.length >= RECENT_CHAT_LIMIT || !createWorkspaceChatSplitSelector(split)(state))
  ) {
    return null
  }
  const activeId = getActiveSidebarWorkspaceId(state.activeWorkspaceKey, state.activeWorktreeId)
  const active = activeId && selectedWorkspaceChat(state, activeId)
  if (
    !active ||
    (state.activeWorkspaceExecutionHostId && state.activeWorkspaceExecutionHostId !== active.owner)
  ) {
    return null
  }

  const pinned = split?.panes ?? [active]
  const ids = new Set(pinned.map((pane) => pane.worktreeId))
  const visibleProjects = new Set<string>()
  for (const pane of pinned) {
    const project = eligibleProject(state, pane)
    if (!project) {
      return null
    }
    visibleProjects.add(project)
  }
  const room = RECENT_CHAT_LIMIT - pinned.length
  const firstByProject = new Map<string, WorkspaceChatSplitPane>()
  const otherChats: WorkspaceChatSplitPane[] = []
  const visibleProjectChats: WorkspaceChatSplitPane[] = []
  for (const row of recent) {
    if (ids.has(row.id)) {
      continue
    }
    const visited = getWorktreeVisitTimestamp(state.lastVisitedAtByWorktreeId, row)
    if (!visited || !Number.isFinite(visited)) {
      continue
    }
    const chat = selectedWorkspaceChat(state, row.id)
    if (
      !chat ||
      chat.owner !== (getPaletteWorktreeExecutionHostId(row) ?? LOCAL_EXECUTION_HOST_ID)
    ) {
      continue
    }
    const project = eligibleProject(state, chat)
    if (!project || project !== (row.projectId ?? row.repoId)) {
      continue
    }
    ids.add(row.id)
    if (!visibleProjects.has(project) && !firstByProject.has(project)) {
      firstByProject.set(project, chat)
      if (firstByProject.size === room) {
        break
      }
    } else {
      const fallback = visibleProjects.has(project) ? visibleProjectChats : otherChats
      if (fallback.length < room) {
        fallback.push(chat)
      }
    }
  }
  const additions = [...firstByProject.values(), ...otherChats, ...visibleProjectChats].slice(
    0,
    room
  )
  if (!additions.length) {
    return null
  }
  const panes = [...pinned, ...additions]
  return { panes, layout: panes.length === 2 ? 'horizontal' : 'grid' }
}
