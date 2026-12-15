import type { Tab, TabGroup } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import type { AppState } from '@/store/types'

type StructuredChatActivationState = Pick<
  AppState,
  | 'activeBrowserTabIdByWorktree'
  | 'activeFileIdByWorktree'
  | 'activeGroupIdByWorktree'
  | 'activeTabIdByWorktree'
  | 'activeTabTypeByWorktree'
  | 'everActivatedWorktreeIds'
  | 'groupsByWorktree'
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

function hasRememberedSurface(state: StructuredChatActivationState, worktreeId: string): boolean {
  return (
    state.everActivatedWorktreeIds.has(worktreeId) ||
    state.activeTabIdByWorktree[worktreeId] != null ||
    state.activeTabTypeByWorktree[worktreeId] != null ||
    state.activeFileIdByWorktree[worktreeId] != null ||
    state.activeBrowserTabIdByWorktree[worktreeId] != null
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
  worktreeId: string
): Tab | null {
  if (hasRememberedSurface(state, worktreeId)) {
    return null
  }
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
    terminals.some((tab) => tab.customLabel != null || tab.color != null)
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
