import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import type { TerminalTab } from '../../../../../shared/workspace-layout/terminal-tab-types'
import type { AppState } from '../../types'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../shared/workspace/identity/floating-workspace-id'
import { workspaceHasLiveMarker } from '../../slices/workspace-attention/workspace-live-markers'

const EMPTY_TABS: TerminalTab[] = []
const EMPTY_UNIFIED_TABS: Tab[] = []

type FloatingWorkspaceUnreadState = Pick<
  AppState,
  'tabsByWorktree' | 'unifiedTabsByWorktree' | 'unreadTerminalTabs' | 'unreadAgentCompletionPanes'
>

type FloatingWorkspaceUnreadCache = {
  tabs: NonNullable<AppState['tabsByWorktree'][string]>
  unifiedTabs: NonNullable<AppState['unifiedTabsByWorktree'][string]>
  unreadTerminalTabs: AppState['unreadTerminalTabs']
  unreadAgentCompletionPanes: AppState['unreadAgentCompletionPanes']
  hasUnread: boolean
}

let floatingWorkspaceUnreadCache: FloatingWorkspaceUnreadCache | null = null

/** Derive floating attention from live tabs’ bell/completion maps, clearing on engagement/close; stale removed-tab entries cannot light it. Share reference-cached projection across mounted launcher/overlay to avoid repeated scans. */
export function selectFloatingWorkspaceHasUnread(state: FloatingWorkspaceUnreadState): boolean {
  const tabs = state.tabsByWorktree[FLOATING_TERMINAL_WORKTREE_ID] ?? EMPTY_TABS
  const unifiedTabs =
    state.unifiedTabsByWorktree[FLOATING_TERMINAL_WORKTREE_ID] ?? EMPTY_UNIFIED_TABS
  const cached = floatingWorkspaceUnreadCache
  if (
    cached &&
    cached.tabs === tabs &&
    cached.unifiedTabs === unifiedTabs &&
    cached.unreadTerminalTabs === state.unreadTerminalTabs &&
    cached.unreadAgentCompletionPanes === state.unreadAgentCompletionPanes
  ) {
    return cached.hasUnread
  }

  const hasUnread =
    (tabs.length > 0 || unifiedTabs.length > 0) &&
    workspaceHasLiveMarker(state, FLOATING_TERMINAL_WORKTREE_ID)

  floatingWorkspaceUnreadCache = {
    tabs,
    unifiedTabs,
    unreadTerminalTabs: state.unreadTerminalTabs,
    unreadAgentCompletionPanes: state.unreadAgentCompletionPanes,
    hasUnread
  }
  return hasUnread
}
