// Pure status and search filters for the Activity inbox toolbar.
import { agentListStatusNeedsYou } from '../../../../../shared/agent-status/presentation/agent-list-status'
import type {
  ActivityInboxStatusFilter,
  ActivityInboxView
} from '../../../../../shared/agent-status/presentation/agents-view-thread-filters'
import { formatBotItemNumber } from '../../../../../shared/bots/items/bot-items'
import { foldSearchText } from '#shared/locale-lowercase-index'
import {
  type ComposedSearchQuery,
  includesComposedSearchText,
  toComposedSearchQuery
} from '../../../../../shared/quick-open/quick-open-path-search'
import {
  activityThreadPlainMessagePreview,
  activityThreadStatusId
} from '../threads/activity-thread-presentation'
import type { AgentPaneThread } from '../threads/activity-thread-types'
import type { ActivityInboxEntry } from './activity-inbox-entries'
import type { MessageEntry } from './ActivityInboxMessageRow'
import { needsActivityInboxAttention } from './activity-inbox-entry-state'
import { agentShownMessage } from '#shared/agent-status/presentation/agent-shown-message'

export type { ActivityInboxStatusFilter }

export function filterActivityInboxEntries(
  entries: readonly ActivityInboxEntry[],
  {
    unreadsOnly,
    openedKey,
    view,
    statusFilter,
    searchQuery,
    messagePlace
  }: {
    unreadsOnly: boolean
    openedKey: string | null
    view: ActivityInboxView
    statusFilter: ActivityInboxStatusFilter
    searchQuery: string
    /** The workspace a message card names, so search finds what the card shows. */
    messagePlace?: (entry: MessageEntry) => string | null
  }
): ActivityInboxEntry[] {
  return entries.filter((entry) => {
    if (unreadsOnly && !isListedUnderUnreads(entry, openedKey)) {
      return false
    }
    return (
      matchesActivityInboxView(entry, view) &&
      matchesActivityInboxStatusFilter(entry, effectiveStatusFilter(view, statusFilter)) &&
      matchesActivityInboxSearch(entry, searchQuery, messagePlace)
    )
  })
}

/** The opened row stays, read or not, until another opens. */
export function isListedUnderUnreads(entry: ActivityInboxEntry, openedKey: string | null): boolean {
  return (!entry.gone && needsActivityInboxAttention(entry)) || entry.key === openedKey
}

export function effectiveStatusFilter(
  view: ActivityInboxView,
  statusFilter: ActivityInboxStatusFilter
): ActivityInboxStatusFilter {
  return view === 'messages' ? 'all' : statusFilter
}

export function matchesActivityInboxView(
  entry: ActivityInboxEntry,
  view: ActivityInboxView
): boolean {
  return view === 'all' || (view === 'messages') === (entry.kind === 'message')
}

export function matchesActivityInboxStatusFilter(
  entry: ActivityInboxEntry,
  filter: ActivityInboxStatusFilter
): boolean {
  if (filter === 'all') {
    return true
  }
  if (entry.kind === 'message') {
    return filter === 'attention' && entry.message.kind === 'question'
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

// Thread identity changes with its data, so its folded text is reused across keystrokes.
const inboxThreadTextCache = new WeakMap<AgentPaneThread, string>()

function inboxThreadText(thread: AgentPaneThread): string {
  const cached = inboxThreadTextCache.get(thread)
  if (cached !== undefined) {
    return cached
  }
  // The search field is one line, so a newline keeps a query from matching across fields.
  const text = foldSearchText(
    [
      thread.paneTitle,
      thread.tab.title,
      thread.responsePreview,
      thread.currentAgentEntry?.prompt,
      agentShownMessage(thread.currentAgentEntry?.lastAssistantMessage),
      thread.latestEvent?.entry.prompt,
      agentShownMessage(thread.latestEvent?.entry.lastAssistantMessage),
      thread.repo?.displayName,
      thread.worktree.displayName,
      thread.worktree.branch,
      activityThreadPlainMessagePreview(thread)
    ].join('\n')
  )
  inboxThreadTextCache.set(thread, text)
  return text
}

export function matchesActivityInboxSearch(
  entry: ActivityInboxEntry,
  rawQuery: string,
  messagePlace?: (entry: MessageEntry) => string | null
): boolean {
  const searchQuery = toComposedSearchQuery(foldSearchText(rawQuery.trim()))
  if (searchQuery.lower.length === 0) {
    return true
  }
  switch (entry.kind) {
    case 'message': {
      const { thread, bot } = entry
      return (
        includesComposedSearchText(entry.searchText, searchQuery) ||
        includesQuery(searchQuery, [
          bot?.name,
          thread?.paneTitle,
          thread?.repo?.displayName,
          thread?.worktree.displayName,
          thread?.worktree.branch,
          messagePlace?.(entry)
        ])
      )
    }
    case 'agent': {
      const { thread, bot } = entry
      return (
        includesQuery(searchQuery, [bot?.name]) ||
        includesComposedSearchText(inboxThreadText(thread), searchQuery)
      )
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
    if (field && includesComposedSearchText(foldSearchText(field), searchQuery)) {
      return true
    }
  }
  return false
}
