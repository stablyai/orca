// Show all chats groups the inbox by state, as the sidebar activity view does, with everything waiting on you first.
import type { Translate } from '@/i18n/use-translate'
import {
  AGENT_LIST_STATUS_RANK,
  type AgentListStatus
} from '../../../../../shared/agent-status/presentation/agent-list-status'
import { getActivityThreadGroup } from '../thread-list/activity-thread-grouping'
import type { ActivityInboxEntry } from './activity-inbox-entries'
import { matchesActivityInboxStatusFilter } from './activity-inbox-filters'

export type ActivityInboxGroup = {
  kind: 'group'
  key: string
  label: string
  state: AgentListStatus
  entries: ActivityInboxEntry[]
}

/** A row of the inbox list: an entry, or with Show all chats a state heading. */
export type ActivityInboxListRow = ActivityInboxEntry | ActivityInboxGroup

/** The entries by state; each group keeps the order given. */
export function groupActivityInboxEntries(
  entries: readonly ActivityInboxEntry[],
  t: Translate
): ActivityInboxGroup[] {
  const groups = new Map<AgentListStatus, ActivityInboxGroup>()
  for (const entry of entries) {
    // Bot items and access requests have no agent status: the Needs you filter's own rule puts them with the asks.
    const agentGroup =
      entry.kind !== 'agent' || matchesActivityInboxStatusFilter(entry, 'attention')
        ? null
        : getActivityThreadGroup(entry.thread, 'status', t)
    const state = agentGroup?.state ?? 'waiting'
    const group = groups.get(state)
    if (group) {
      group.entries.push(entry)
    } else {
      groups.set(state, {
        kind: 'group',
        key: `group:${state}`,
        label: agentGroup?.label ?? t('activityInbox.statusAttention', 'Needs you'),
        state,
        entries: [entry]
      })
    }
  }
  return [...groups.values()].sort(
    (a, b) => AGENT_LIST_STATUS_RANK[a.state] - AGENT_LIST_STATUS_RANK[b.state]
  )
}
