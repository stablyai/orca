import type { Tab, TabGroup } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import type { AppState } from '@/store/types'
import { getWorktreeVisitTimestamp, type WorktreeVisitOwner } from './worktree-visit-recency'

type StructuredChatActivationState = Pick<
  AppState,
  | 'activeGroupIdByWorktree'
  | 'everActivatedWorktreeIds'
  | 'groupsByWorktree'
  | 'lastVisitedAtByWorktreeId'
  | 'tabsByWorktree'
  | 'unifiedTabsByWorktree'
>

function activeGroupFor(
  state: StructuredChatActivationState,
  worktreeId: string
): TabGroup | undefined {
  const groups = state.groupsByWorktree[worktreeId] ?? []
  const activeGroupId = state.activeGroupIdByWorktree[worktreeId]
  return (
    (activeGroupId ? groups.find((group) => group.id === activeGroupId) : undefined) ?? groups[0]
  )
}

/** Only signals a user visit writes: a background shell sets activeTabIdByWorktree by itself. */
function wasVisited(state: StructuredChatActivationState, worktree: WorktreeVisitOwner): boolean {
  return (
    state.everActivatedWorktreeIds.has(worktree.id) ||
    getWorktreeVisitTimestamp(state.lastVisitedAtByWorktreeId, worktree) !== undefined
  )
}

function orderedTabs(state: StructuredChatActivationState, worktreeId: string): readonly Tab[] {
  const tabs = state.unifiedTabsByWorktree[worktreeId] ?? []
  const group = activeGroupFor(state, worktreeId)
  if (!group) {
    return tabs
  }
  const byId = new Map(tabs.map((tab) => [tab.id, tab]))
  return group.tabOrder.flatMap((tabId) => byId.get(tabId) ?? [])
}

/** A chat already running in an untouched Git worktree is its opening surface, not the seeded shell. */
export function structuredChatTabForWorktreeActivation(
  state: StructuredChatActivationState,
  worktree: WorktreeVisitOwner
): Tab | null {
  if (wasVisited(state, worktree)) {
    return null
  }
  const worktreeId = worktree.id
  const tabs = state.unifiedTabsByWorktree[worktreeId] ?? []
  if (
    !tabs.some((tab) => tab.contentType === 'agent-session') ||
    (state.groupsByWorktree[worktreeId]?.length ?? 0) > 1
  ) {
    return null
  }
  if (
    tabs.some((tab) => tab.contentType !== 'terminal' && tab.contentType !== 'agent-session') ||
    tabs.some((tab) => tab.lastFocusedAt !== undefined)
  ) {
    return null
  }
  const terminals = tabs.filter((tab) => tab.contentType === 'terminal')
  if (
    terminals.length > 1 ||
    terminals.some((tab) => tab.customLabel != null || tab.color != null) ||
    (state.tabsByWorktree[worktreeId] ?? []).some((tab) => tab.launchAgent)
  ) {
    return null
  }
  const group = activeGroupFor(state, worktreeId)
  const activeTab = group?.activeTabId
    ? tabs.find((tab) => tab.id === group.activeTabId)
    : undefined
  if (activeTab && activeTab.contentType !== 'terminal') {
    return null
  }
  return (
    orderedTabs(state, worktreeId).find((tab) => tab.contentType === 'agent-session') ??
    tabs.find((tab) => tab.contentType === 'agent-session') ??
    null
  )
}
