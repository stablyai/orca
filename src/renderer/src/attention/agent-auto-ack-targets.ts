import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../shared/workspace/identity/floating-workspace-id'
import { isOrcaWindowForegroundFocused } from '@/attention/orca-window-foreground-focus'
import { isStructuredTab } from '../../../shared/agent-session/view/structured-agent-session-tab'
import type {
  Tab,
  TabGroup,
  TabGroupLayoutNode
} from '../../../shared/workspace-layout/tab-groups/tab-types'
import { collectTabGroupLayoutGroupIds } from '../../../shared/workspace-layout/tab-groups/tab-group-moves'
import { isPresenceConfirmed } from './agent-auto-ack-presence'
import { botGroupRoomSessions } from '@/lib/bot-group-room-sessions'
import {
  selectFloatingWorkspacePanelVisible,
  type FloatingWorkspacePanelVisibilityState
} from '@/store/workspaces/floating/floating-workspace-panel-selector'
import { onScreenWorkspaceIds as onScreenGridWorkspaceIds } from '@/lib/workspace/grid-view/grid-view-core-store'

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
  layoutByWorktree?: Readonly<Record<string, TabGroupLayoutNode | undefined>>
  groupsByWorktree: Readonly<Record<string, readonly Pick<TabGroup, 'id' | 'activeTabId'>[]>>
  activeGroupIdByWorktree: Readonly<Record<string, string | null | undefined>>
  unifiedTabsByWorktree: Readonly<Record<string, readonly Tab[]>>
}

/** Collect visible split groups, focused first; unified selection wins because chat can replace a terminal whose legacy active ID still names hidden content. */
function resolveWorkspaceAutoAckTargets(
  state: AutoAckTargetState,
  worktreeId: string
): AutoAckTabTarget[] {
  const groups = state.groupsByWorktree[worktreeId] ?? []
  const focusedGroupId = state.activeGroupIdByWorktree[worktreeId] ?? groups[0]?.id
  const groupIds = new Set(focusedGroupId ? [focusedGroupId] : [])
  collectTabGroupLayoutGroupIds(state.layoutByWorktree?.[worktreeId], groupIds)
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

/** Pair on-screen targets with workspaces; floating-panel visibility owns its gate because it overlays every view and never becomes global activeTabId. */
export function resolveAutoAckTabTargets(state: AutoAckTargetState): AutoAckTabTarget[] {
  // The floating pane is on top when two worktrees claim the same tab ID.
  const targets = selectFloatingWorkspacePanelVisible(state)
    ? resolveWorkspaceAutoAckTargets(state, FLOATING_TERMINAL_WORKTREE_ID)
    : []
  for (const workspaceId of shownTerminalWorkspaceIds(state)) {
    for (const target of resolveWorkspaceAutoAckTargets(state, workspaceId)) {
      if (!targets.some((existing) => existing.tabId === target.tabId)) {
        targets.push(target)
      }
    }
  }
  return targets
}

/**
 * The workbench workspace whose agent output counts as read: the active one. Other grid cells are on
 * screen too, but their output stays unread (and their header green) until the cell is made active.
 */
function shownTerminalWorkspaceIds(state: AutoAckTargetState): readonly string[] {
  if (state.activeView !== 'terminal' || !state.activeWorktreeId) {
    return []
  }
  return [state.activeWorktreeId]
}

/** The active workspace or a grid cell drawn beside it: in sight, so no desktop notification for it. */
export function isWorkspaceInSight(
  state: Pick<AutoAckTargetState, 'activeView' | 'activeWorktreeId'>,
  workspaceId: string
): boolean {
  return (
    state.activeWorktreeId === workspaceId ||
    (state.activeView === 'terminal' &&
      onScreenGridWorkspaceIds(state.activeWorktreeId).includes(workspaceId))
  )
}

export function onScreenWorkspaceIds(state: AutoAckTargetState): string[] {
  const workspaceIds = selectFloatingWorkspacePanelVisible(state)
    ? [FLOATING_TERMINAL_WORKTREE_ID]
    : []
  workspaceIds.push(...shownTerminalWorkspaceIds(state))
  return workspaceIds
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
