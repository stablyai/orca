import type { ActiveRightSidebarTab, RightSidebarExplorerView } from '#shared/ui-chrome/ui-chrome-types'
import {
  parseRightSidebarWorkspaceState,
  type RightSidebarWorkspaceState
} from '#shared/ui-chrome/right-sidebar-workspace-state'
import type { AppState } from '../../types'
import { normalizeRightSidebarRoute } from './right-sidebar-route'

/** The right sidebar fields a workspace switch rewrites, plus the saved-state map it snapshots into. */
export type RightSidebarWorkspaceSwitchPatch = {
  rightSidebarStateByWorktree?: Record<string, RightSidebarWorkspaceState>
  rightSidebarOpen?: boolean
  rightSidebarTab?: ActiveRightSidebarTab
  rightSidebarExplorerView?: RightSidebarExplorerView
  rightSidebarWidth?: number
  rightSidebarOpenBeforeBots?: null
  rightSidebarTabBeforeBots?: null
}

type RightSidebarWorkspaceSwitchState = Pick<
  AppState,
  | 'activeWorktreeId'
  | 'rightSidebarOpen'
  | 'rightSidebarTab'
  | 'rightSidebarWidth'
  | 'rightSidebarOpenBeforeBots'
  | 'rightSidebarStateByWorktree'
  | 'rightSidebarStatePerWorkspace'
>

function sameWorkspaceState(
  saved: RightSidebarWorkspaceState | undefined,
  current: RightSidebarWorkspaceState
): boolean {
  return (
    saved !== undefined &&
    saved.open === current.open &&
    saved.tab === current.tab &&
    saved.width === current.width
  )
}

/**
 * Per-workspace right sidebar memory for a workspace switch; empty unless the setting is on.
 * The outgoing workspace's panel is saved, and the incoming one's saved panel comes back without
 * a route request. A workspace with nothing saved keeps whatever is showing. Bot pages stand in
 * for a workspace choice and keep their own panel memory, so their panel is never saved; leaving
 * one still restores the destination's saved panel and hands it over from the bot panel memory,
 * unless the destination is another bot page, whose own memory must keep the pre-bot choice.
 * A null destination only saves the outgoing workspace (the panel stays up while the selection clears).
 */
export function switchRightSidebarWorkspaceState(
  state: RightSidebarWorkspaceSwitchState,
  nextWorktreeId: string | null,
  options?: { nextIsBotPage?: boolean }
): RightSidebarWorkspaceSwitchPatch {
  if (state.rightSidebarStatePerWorkspace !== true) {
    return {}
  }
  const outgoingId = state.activeWorktreeId
  if (outgoingId === nextWorktreeId) {
    return {}
  }
  // rightSidebarOpenBeforeBots is set only while a bot page owns the panel.
  const leavingBotPage = state.rightSidebarOpenBeforeBots !== null
  const patch: RightSidebarWorkspaceSwitchPatch = {}
  let savedByWorktree = state.rightSidebarStateByWorktree ?? {}
  if (outgoingId && !leavingBotPage) {
    const outgoing: RightSidebarWorkspaceState = {
      open: state.rightSidebarOpen,
      tab: state.rightSidebarTab,
      width: state.rightSidebarWidth
    }
    if (!sameWorkspaceState(savedByWorktree[outgoingId], outgoing)) {
      savedByWorktree = { ...savedByWorktree, [outgoingId]: outgoing }
      patch.rightSidebarStateByWorktree = savedByWorktree
    }
  }
  if (nextWorktreeId === null) {
    return patch
  }
  const restored = parseRightSidebarWorkspaceState(savedByWorktree[nextWorktreeId])
  if (restored) {
    patch.rightSidebarOpen = restored.open
    if (restored.tab !== undefined) {
      // A restore is not a route request, so the route request id stays and folder tab memory keeps its say.
      const route = normalizeRightSidebarRoute(restored.tab)
      patch.rightSidebarTab = route.rightSidebarTab
      patch.rightSidebarExplorerView = route.rightSidebarExplorerView
    }
    if (restored.width !== undefined) {
      patch.rightSidebarWidth = restored.width
    }
    if (leavingBotPage && options?.nextIsBotPage !== true) {
      // Why: the bot panel effect puts the pre-bot panel back when beforeBots is set; clearing it hands the panel to the restored state.
      patch.rightSidebarOpenBeforeBots = null
      if (restored.tab !== undefined) {
        patch.rightSidebarTabBeforeBots = null
      }
    }
  }
  return patch
}
