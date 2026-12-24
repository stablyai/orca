// Pure status and search filters for the Activity inbox toolbar.
import { agentListStatusNeedsYou } from '../../../../../shared/agent-status/presentation/agent-list-status'
import type { ActivityInboxStatusFilter } from '../../../../../shared/agent-status/presentation/agents-view-thread-filters'
import { formatBotItemNumber } from '../../../../../shared/bots/bot-items'
import {
  type ComposedSearchQuery,
  includesComposedSearchText,
  toComposedSearchQuery
} from '../../../../../shared/quick-open/quick-open-path-search'
import { activityThreadStatusId } from '../threads/activity-thread-presentation'
import type { ActivityInboxEntry } from './activity-inbox-entries'
import { needsActivityInboxAttention } from './activity-inbox-entry-state'

export type { ActivityInboxStatusFilter }

const NO_KEYS: ReadonlySet<string> = new Set()

export function filterActivityInboxEntries(
  entries: readonly ActivityInboxEntry[],
  {
    unreadsOnly,
    keptWhileUnreadsOnly,
    statusFilter,
    searchQuery,
    leftNeedsYouItemKeys = NO_KEYS
  }: {
    unreadsOnly: boolean
    keptWhileUnreadsOnly: ReadonlySet<string>
    statusFilter: ActivityInboxStatusFilter
    searchQuery: string
    /** Opened item rows a live host's fresh read confirms left Needs you; only the attention filter hides them. */
    leftNeedsYouItemKeys?: ReadonlySet<string>
  }
): ActivityInboxEntry[] {
  return entries.filter((entry) => {
    if (unreadsOnly && !isListedUnderUnreads(entry, keptWhileUnreadsOnly)) {
      return false
    }
    return (
      matchesActivityInboxStatusFilter(entry, statusFilter, leftNeedsYouItemKeys) &&
      matchesActivityInboxSearch(entry, searchQuery)
    )
  })
}

export function isListedUnderUnreads(
  entry: ActivityInboxEntry,
  keptWhileUnreadsOnly: ReadonlySet<string>
): boolean {
  return (!entry.gone && needsActivityInboxAttention(entry)) || keptWhileUnreadsOnly.has(entry.key)
}

export function matchesActivityInboxStatusFilter(
  entry: ActivityInboxEntry,
  filter: ActivityInboxStatusFilter,
  leftNeedsYouItemKeys: ReadonlySet<string> = NO_KEYS
): boolean {
  if (filter === 'all') {
    return true
  }
  if (entry.kind === 'access') {
    return filter === 'attention'
  }
  if (entry.kind === 'item') {
    return filter === 'attention' && !leftNeedsYouItemKeys.has(entry.key)
  }
  const status = activityThreadStatusId(entry.thread)
  switch (filter) {
    case 'attention':
      return entry.todo === true || entry.ask || agentListStatusNeedsYou(status)
    case 'done':
      return !entry.todo && !entry.ask && status === 'done'
    case 'failed':
      return status === 'failed'
  }
}

export function matchesActivityInboxSearch(entry: ActivityInboxEntry, rawQuery: string): boolean {
  const searchQuery = toComposedSearchQuery(rawQuery.trim())
  if (searchQuery.lower.length === 0) {
    return true
  }
  switch (entry.kind) {
    case 'agent': {
      const { thread, bot } = entry
      return includesQuery(searchQuery, [
        bot?.name,
        thread.paneTitle,
        thread.tab.title,
        thread.responsePreview,
        thread.currentAgentEntry?.prompt,
        thread.currentAgentEntry?.lastAssistantMessage,
        thread.latestEvent?.entry.prompt,
        thread.latestEvent?.entry.lastAssistantMessage,
        thread.repo?.displayName,
        thread.worktree.displayName,
        thread.worktree.branch
      ])
    }
    case 'item': {
      const { bot, item } = entry
      return includesQuery(searchQuery, [
        bot.name,
        item.title,
        item.question?.gist,
        item.waitingAsk,
        formatBotItemNumber(item.number)
      ])
    }
    case 'access': {
      const { bot, request } = entry
      return includesQuery(searchQuery, [
        bot?.name,
        request.requester.name,
        request.requester.handle,
        request.source
      ])
    }
  }
}

function includesQuery(
  searchQuery: ComposedSearchQuery,
  fields: readonly (string | null | undefined)[]
): boolean {
  for (const field of fields) {
    if (field && includesComposedSearchText(field.toLowerCase(), searchQuery)) {
      return true
    }
  }
  return false
}
