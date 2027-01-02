// Status, search and Agents-scope filters for the Activity inbox.
import { agentListStatusNeedsYou } from '../../../../../shared/agent-status/presentation/agent-list-status'
import type { ActivityInboxStatusFilter } from '../../../../../shared/agent-status/presentation/agents-view-thread-filters'
import { formatBotItemNumber } from '../../../../../shared/bots/items/bot-items'
import { foldSearchText } from '#shared/locale-lowercase-index'
import {
  type ComposedSearchQuery,
  includesComposedSearchText,
  toSearchWords
} from '../../../../../shared/quick-open/quick-open-path-search'
import {
  activityThreadPlainMessagePreview,
  activityThreadStatusId
} from '../threads/activity-thread-presentation'
import type { AgentPaneThread } from '../threads/activity-thread-types'
import {
  isActivityScopeActive,
  threadMatchesActivityScope,
  type ActivityScopeFilter
} from '../thread-list/activity-scope-filter'
import { isSharedBotHost } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import type { ActivityInboxEntry } from './activity-inbox-entries'
import { needsActivityInboxAttention } from './activity-inbox-entry-state'
import { agentShownMessage } from '#shared/agent-status/presentation/agent-shown-message'

export type { ActivityInboxStatusFilter }

export function filterActivityInboxEntries(
  entries: readonly ActivityInboxEntry[],
  {
    unreadsOnly,
    openedKey,
    statusFilter,
    searchQuery,
    scope
  }: {
    unreadsOnly: boolean
    openedKey: string | null
    statusFilter: ActivityInboxStatusFilter
    searchQuery: string
    scope: ActivityScopeFilter
  }
): ActivityInboxEntry[] {
  const scoped = isActivityScopeActive(scope)
  const searchWords = toSearchWords(searchQuery)
  return entries.filter((entry) => {
    if (unreadsOnly && !isListedUnderUnreads(entry, openedKey)) {
      return false
    }
    // The opened row stays, so changing scope can't vanish it, as in the Agents list.
    if (scoped && entry.key !== openedKey && !matchesActivityScope(entry, scope)) {
      return false
    }
    return (
      matchesActivityInboxStatusFilter(entry, statusFilter) &&
      matchesActivityInboxSearch(entry, searchWords)
    )
  })
}

function matchesActivityScope(entry: ActivityInboxEntry, scope: ActivityScopeFilter): boolean {
  switch (entry.kind) {
    case 'agent':
      return threadMatchesActivityScope(entry.thread, scope)
    case 'item':
      return botHostInScope(entry.bot.hostId, scope)
    case 'access':
      return botHostInScope(entry.request.hostId, scope)
  }
}

/** Bots have no project; a shared bot's host is not in the Hosts list, so it is never hidden. */
export function botHostInScope(hostId: ExecutionHostId, scope: ActivityScopeFilter): boolean {
  return !scope.visibleHostIds || scope.visibleHostIds.includes(hostId) || isSharedBotHost(hostId)
}

/** The opened row stays, read or not, until another opens. */
export function isListedUnderUnreads(entry: ActivityInboxEntry, openedKey: string | null): boolean {
  return (!entry.gone && needsActivityInboxAttention(entry)) || entry.key === openedKey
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
  const status = activityThreadStatusId(entry.result ?? entry.thread)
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

function matchesActivityInboxSearch(
  entry: ActivityInboxEntry,
  searchWords: readonly ComposedSearchQuery[]
): boolean {
  if (searchWords.length === 0) {
    return true
  }
  switch (entry.kind) {
    case 'agent': {
      const { thread, bot } = entry
      const botName = bot?.name ? foldSearchText(bot.name) : ''
      const threadText = inboxThreadText(entry.result ?? thread)
      return searchWords.every(
        (word) =>
          (botName !== '' && includesComposedSearchText(botName, word)) ||
          includesComposedSearchText(threadText, word)
      )
    }
    case 'item': {
      const { bot, item } = entry
      return includesAllWords(searchWords, [
        bot.name,
        item.title,
        item.question?.gist,
        item.waitingAsk,
        formatBotItemNumber(item.number)
      ])
    }
    case 'access': {
      const { bot, request } = entry
      return includesAllWords(searchWords, [
        bot?.name,
        request.requester.name,
        request.requester.handle,
        request.source
      ])
    }
  }
}

function includesAllWords(
  searchWords: readonly ComposedSearchQuery[],
  fields: readonly (string | null | undefined)[]
): boolean {
  const foldedFields: string[] = []
  for (const field of fields) {
    if (field) {
      foldedFields.push(foldSearchText(field))
    }
  }
  return searchWords.every((word) =>
    foldedFields.some((field) => includesComposedSearchText(field, word))
  )
}
