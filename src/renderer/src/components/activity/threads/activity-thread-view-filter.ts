import { isRunningActivityState } from '../events/activity-event-state'
import { activityThreadNeedsAttention } from './activity-thread-presentation'
import type { ThreadReadFilter } from '../../../../../shared/agent-status/presentation/agents-view-thread-filters'
import type { AgentPaneThread } from './activity-thread-types'

export type ActivityThreadViewFilter = {
  readFilter: ThreadReadFilter
  needsYouOnly: boolean
  matchesSearchQuery: ((thread: AgentPaneThread) => boolean) | null
  effectiveSelectedPaneKey: string | null
  showChildAgents: boolean
  hiddenChildAgentPaneKeys: ReadonlySet<string>
}

export function filterThreadsForView(
  threads: AgentPaneThread[],
  {
    readFilter,
    needsYouOnly,
    matchesSearchQuery,
    effectiveSelectedPaneKey,
    showChildAgents,
    hiddenChildAgentPaneKeys
  }: ActivityThreadViewFilter
): AgentPaneThread[] {
  return threads.filter((thread) => {
    // Keep live agents and the selected row visible after marking read; migration blocks are unavailable.
    if (
      readFilter === 'unread' &&
      !thread.unread &&
      (!isRunningActivityState(thread.currentAgentState) ||
        thread.migrationUnsupportedPtyId !== undefined) &&
      thread.paneKey !== effectiveSelectedPaneKey
    ) {
      return false
    }
    // Why: keep the selected row visible so its detail pane does not vanish under a filter.
    if (
      needsYouOnly &&
      !activityThreadNeedsAttention(thread) &&
      thread.paneKey !== effectiveSelectedPaneKey
    ) {
      return false
    }
    // Why: child agents (e.g. dispatched orchestration workers) are hidden by default to keep top-level agent views focused on root tasks; a live child always keeps its own row.
    if (
      !showChildAgents &&
      hiddenChildAgentPaneKeys.has(thread.paneKey) &&
      thread.paneKey !== effectiveSelectedPaneKey
    ) {
      return false
    }
    return matchesSearchQuery !== null && matchesSearchQuery(thread)
  })
}

export function selectBadgeCountThreads({
  scopeVisibleThreads,
  visibleThreads,
  badgeCountsIgnoreNeedsYou,
  needsYouOnly,
  filter
}: {
  scopeVisibleThreads: AgentPaneThread[]
  visibleThreads: AgentPaneThread[]
  badgeCountsIgnoreNeedsYou: boolean
  needsYouOnly: boolean
  filter: ActivityThreadViewFilter
}): AgentPaneThread[] {
  if (!badgeCountsIgnoreNeedsYou || !needsYouOnly) {
    return visibleThreads
  }
  return filterThreadsForView(scopeVisibleThreads, { ...filter, needsYouOnly: false })
}
