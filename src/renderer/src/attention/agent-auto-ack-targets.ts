import type { AppState } from '@/store/types'
import { FLOATING_TERMINAL_WORKTREE_ID } from '#shared/workspace/identity/floating-workspace-id'
import { isOrcaWindowForegroundFocused } from '@/attention/orca-window-foreground-focus'
import { isStructuredTab } from '#shared/agent-session/view/structured-agent-session-tab'
import type {
  Tab,
  TabGroup,
  TabGroupLayoutNode
} from '#shared/workspace-layout/tab-groups/tab-types'
import { collectTabGroupLayoutGroupIds } from '#shared/workspace-layout/tab-groups/tab-group-moves'
import { isPresenceConfirmed } from './agent-auto-ack-presence'
import { botGroupRoomSessions } from '@/lib/bot-group-room-sessions'
import { shownStartPage } from '@/store/slices/ui/start-page-state'
import {
  selectFloatingWorkspacePanelVisible,
  type FloatingWorkspacePanelVisibilityState
} from '@/store/workspaces/floating/floating-workspace-panel-selector'

export type AutoAckTabTarget = {
  tabId: string
  worktreeId: string | null
  /** Which adapter owns `tabId`: a terminal tab id, or a structured chat's unified tab id. */
  surfaceKind: 'terminal' | 'structured'
  /** A structured target's conversation, whose address its pane keys carry. */
  sessionId?: string
}

export type AutoAckTargetState = FloatingWorkspacePanelVisibilityState & {
  activeView: string
  activeWorktreeId: string | null
  startPages: AppState['startPages']
  layoutByWorktree?: Readonly<Record<string, TabGroupLayoutNode | undefined>>
  groupsByWorktree: Readonly<Record<string, readonly Pick<TabGroup, 'id' | 'activeTabId'>[]>>
  activeGroupIdByWorktree: Readonly<Record<string, string | null | undefined>>
  unifiedTabsByWorktree: Readonly<Record<string, readonly Tab[]>>
}

function focusedGroupIdOf(state: AutoAckTargetState, worktreeId: string): string | undefined {
  return state.activeGroupIdByWorktree[worktreeId] ?? state.groupsByWorktree[worktreeId]?.[0]?.id
}

/** Collect visible split groups, focused first. */
function resolveWorkspaceAutoAckTargets(
  state: AutoAckTargetState,
  worktreeId: string
): AutoAckTabTarget[] {
  const focusedGroupId = focusedGroupIdOf(state, worktreeId)
  const groupIds = new Set(focusedGroupId ? [focusedGroupId] : [])
  collectTabGroupLayoutGroupIds(state.layoutByWorktree?.[worktreeId], groupIds)
  return resolveGroupAutoAckTargets(state, worktreeId, groupIds)
}

/** Unified selection wins because chat can replace a terminal whose legacy active ID still names hidden content. */
function resolveGroupAutoAckTargets(
  state: AutoAckTargetState,
  worktreeId: string,
  groupIds: Iterable<string>
): AutoAckTabTarget[] {
  const groups = state.groupsByWorktree[worktreeId] ?? []
  const tabs = state.unifiedTabsByWorktree[worktreeId] ?? []
  const targets: AutoAckTabTarget[] = []
  for (const groupId of groupIds) {
    const activeTabId = groups.find((group) => group.id === groupId)?.activeTabId
    const tab = activeTabId ? tabs.find((candidate) => candidate.id === activeTabId) : undefined
    if (tab && isStructuredTab(tab)) {
      targets.push({
        tabId: tab.id,
        worktreeId,
        surfaceKind: 'structured',
        sessionId: tab.entityId
      })
    } else if (tab?.contentType === 'terminal') {
      targets.push({ tabId: tab.entityId, worktreeId, surfaceKind: 'terminal' })
    } else if (tab?.contentType === 'room') {
      // A room shows only its own members' chats, never its sibling threads'.
      for (const session of botGroupRoomSessions(tab.entityId)) {
        targets.push({
          tabId: session.id,
          worktreeId,
          surfaceKind: 'structured',
          sessionId: session.sessionId
        })
      }
    }
  }
  return targets
}

/** The selected workspace, unless another view or the start page covers it. */
function activeWorkspaceIdInView(
  state: Pick<AutoAckTargetState, 'activeView' | 'activeWorktreeId' | 'startPages'>
): string | null {
  return state.activeView === 'terminal' && !shownStartPage(state.startPages)
    ? state.activeWorktreeId
    : null
}

/** Pair on-screen targets with workspaces; floating-panel visibility owns its gate because it overlays every view and never becomes global activeTabId. */
export function resolveAutoAckTabTargets(state: AutoAckTargetState): AutoAckTabTarget[] {
  // The floating pane is on top when two worktrees claim the same tab ID.
  const targets = selectFloatingWorkspacePanelVisible(state)
    ? resolveWorkspaceAutoAckTargets(state, FLOATING_TERMINAL_WORKTREE_ID)
    : []
  const activeWorkspaceId = activeWorkspaceIdInView(state)
  if (!activeWorkspaceId) {
    return targets
  }
  for (const target of resolveWorkspaceAutoAckTargets(state, activeWorkspaceId)) {
    if (!targets.some((existing) => existing.tabId === target.tabId)) {
      targets.push(target)
    }
  }
  return targets
}

/** The on-screen tabs in each workspace's focused split group. */
export function focusedAutoAckTabIds(state: AutoAckTargetState): string[] {
  return onScreenWorkspaceIds(state).flatMap((worktreeId) => {
    const groupId = focusedGroupIdOf(state, worktreeId)
    return groupId
      ? resolveGroupAutoAckTargets(state, worktreeId, [groupId]).map(({ tabId }) => tabId)
      : []
  })
}

export function onScreenWorkspaceIds(state: AutoAckTargetState): string[] {
  const workspaceIds = selectFloatingWorkspacePanelVisible(state)
    ? [FLOATING_TERMINAL_WORKTREE_ID]
    : []
  const activeWorkspaceId = activeWorkspaceIdInView(state)
  if (activeWorkspaceId) {
    workspaceIds.push(activeWorkspaceId)
  }
  return workspaceIds
}

/** Selected and not covered by a full page, or the open floating panel; main checks the window's own focus. */
export function isActiveWorkspaceInView(
  state: Pick<AppState, 'activeView' | 'activeWorktreeId' | 'startPages'> &
    FloatingWorkspacePanelVisibilityState,
  workspaceId: string
): boolean {
  // Why: the floating panel overlays every view and never becomes the selected workspace.
  if (workspaceId === FLOATING_TERMINAL_WORKTREE_ID) {
    return selectFloatingWorkspacePanelVisible(state)
  }
  return activeWorkspaceIdInView(state) === workspaceId
}

/** In view and not covered by the Agents drawer, unless the drawer's dialog shows one of its agents. */
export function isActiveWorkspaceUncovered(
  state: Pick<
    AppState,
    | 'activeView'
    | 'activeWorktreeId'
    | 'startPages'
    | 'agentDashboardDrawerOpen'
    | 'agentDashboardDialogWorktreeId'
  > &
    FloatingWorkspacePanelVisibilityState,
  workspaceId: string
): boolean {
  return (
    isActiveWorkspaceInView(state, workspaceId) &&
    (!state.agentDashboardDrawerOpen || state.agentDashboardDialogWorktreeId === workspaceId)
  )
}

export function isWorkspaceOnScreen(state: AutoAckTargetState, workspaceId: string): boolean {
  return (
    isOrcaWindowForegroundFocused() &&
    isPresenceConfirmed() &&
    onScreenWorkspaceIds(state).includes(workspaceId)
  )
}

/** Use the scan’s visibility/focus/presence gate so marking skips exactly the attention the scan would immediately acknowledge. */
export function isTabOnScreen(
  state: AutoAckTargetState,
  worktreeId: string,
  tabId: string,
  surfaceKind: AutoAckTabTarget['surfaceKind']
): boolean {
  return (
    isOrcaWindowForegroundFocused() &&
    isPresenceConfirmed() &&
    resolveAutoAckTabTargets(state).some(
      (target) =>
        target.surfaceKind === surfaceKind &&
        target.tabId === tabId &&
        target.worktreeId === worktreeId
    )
  )
}
