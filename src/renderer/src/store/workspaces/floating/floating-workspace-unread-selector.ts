import type { AppState } from '../../types'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../shared/workspace/identity/floating-workspace-id'
import { workspaceHasLiveMarker } from '../../slices/workspace-attention/workspace-live-markers'

type FloatingWorkspaceUnreadState = Pick<
  AppState,
  'tabsByWorktree' | 'unifiedTabsByWorktree' | 'unreadTerminalTabs' | 'unreadAgentCompletionPanes'
>

type FloatingWorkspaceUnreadCache = {
  tabs: NonNullable<AppState['tabsByWorktree'][string]>
  chats: NonNullable<AppState['unifiedTabsByWorktree'][string]>
  unreadTerminalTabs: AppState['unreadTerminalTabs']
  unreadAgentCompletionPanes: AppState['unreadAgentCompletionPanes']
  hasUnread: boolean
}

let floatingWorkspaceUnreadCache: FloatingWorkspaceUnreadCache | null = null

/** Derive floating attention from live tabs' bell/completion maps, clearing on engagement/close; stale removed-tab entries cannot light it. Chat (`agent-session`) tabs live in the unified bucket, so they count via the shared live-marker walk. Share reference-cached projection across mounted launcher/overlay to avoid repeated scans. */
export function selectFloatingWorkspaceHasUnread(state: FloatingWorkspaceUnreadState): boolean {
  const tabs = state.tabsByWorktree[FLOATING_TERMINAL_WORKTREE_ID]
  const chats = state.unifiedTabsByWorktree[FLOATING_TERMINAL_WORKTREE_ID]
  const cached = floatingWorkspaceUnreadCache
  if (
    cached &&
    cached.tabs === tabs &&
    cached.chats === chats &&
    cached.unreadTerminalTabs === state.unreadTerminalTabs &&
    cached.unreadAgentCompletionPanes === state.unreadAgentCompletionPanes
  ) {
    return cached.hasUnread
  }

  const hasUnread = workspaceHasLiveMarker(state, FLOATING_TERMINAL_WORKTREE_ID)

  floatingWorkspaceUnreadCache = {
    tabs,
    chats,
    unreadTerminalTabs: state.unreadTerminalTabs,
    unreadAgentCompletionPanes: state.unreadAgentCompletionPanes,
    hasUnread
  }
  return hasUnread
}
