// Pure source, status, and search filters for the Activity inbox toolbar.
import { agentListStatusNeedsYou } from '../../../../../shared/agent-status/presentation/agent-list-status'
import type {
  ActivityInboxSourceFilter,
  ActivityInboxStatusFilter
} from '../../../../../shared/agent-status/presentation/agents-view-thread-filters'
import { formatBotItemNumber } from '../../../../../shared/bots/bot-items'
import {
  type ComposedSearchQuery,
  includesComposedSearchText,
  toComposedSearchQuery
} from '../../../../../shared/quick-open/quick-open-path-search'
import { activityThreadStatusId } from '../threads/activity-thread-presentation'
import type { ActivityInboxEntry } from './activity-inbox-entries'
import { needsActivityInboxAttention } from './activity-inbox-entry-state'

export type { ActivityInboxSourceFilter, ActivityInboxStatusFilter }

export function filterActivityInboxEntries(
  entries: readonly ActivityInboxEntry[],
  {
    unreadsOnly,
    keptWhileUnreadsOnly,
    sourceFilter = 'all',
    statusFilter,
    searchQuery
  }: {
    unreadsOnly: boolean
    keptWhileUnreadsOnly: ReadonlySet<string>
    sourceFilter?: ActivityInboxSourceFilter
    statusFilter: ActivityInboxStatusFilter
    searchQuery: string
  }
): ActivityInboxEntry[] {
  return entries.filter((entry) => {
    if (unreadsOnly && !isListedUnderUnreads(entry, keptWhileUnreadsOnly)) {
      return false
    }
    return (
      matchesActivityInboxSourceFilter(entry, sourceFilter) &&
      matchesActivityInboxStatusFilter(entry, statusFilter) &&
      matchesActivityInboxSearch(entry, searchQuery)
    )
  })
}

export function matchesActivityInboxSourceFilter(
  entry: ActivityInboxEntry,
  filter: ActivityInboxSourceFilter
): boolean {
  switch (filter) {
    case 'all':
      return true
    case 'bots':
      return entry.kind === 'item' || entry.kind === 'access' || entry.bot !== null
    case 'agents':
      return entry.kind === 'agent' && entry.bot === null
  }
}

export function isListedUnderUnreads(
  entry: ActivityInboxEntry,
  keptWhileUnreadsOnly: ReadonlySet<string>
): boolean {
  return (!entry.gone && needsActivityInboxAttention(entry)) || keptWhileUnreadsOnly.has(entry.key)
}

export function matchesActivityInboxStatusFilter(
  entry: ActivityInboxEntry,
  filter: ActivityInboxStatusFilter
): boolean {
  if (filter === 'all') {
    return true
  }
  if (entry.kind === 'access' || entry.kind === 'item') {
    return filter === 'attention'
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
