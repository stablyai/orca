// Pure status and search filters for the Activity inbox toolbar.
import { agentListStatusNeedsYou } from '../../../../../shared/agent-status/presentation/agent-list-status'
import type { ActivityInboxStatusFilter } from '../../../../../shared/agent-status/presentation/agents-view-thread-filters'
import { formatBotItemNumber } from '../../../../../shared/bots/items/bot-items'
import { botItemAskText } from '#shared/bots/items/bot-item-ask'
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
import type { ActivityInboxEntry } from './activity-inbox-entries'
import { needsActivityInboxAttention } from './activity-inbox-entry-state'
import { agentShownMessage } from '#shared/agent-status/presentation/agent-shown-message'
import { formatAgentTypeLabel } from '#shared/agent-status/presentation/agent-type-label'
import { markdownPlainText } from '#shared/markdown/markdown-plain-text'

export type { ActivityInboxStatusFilter }

export function filterActivityInboxEntries(
  entries: readonly ActivityInboxEntry[],
  {
    unreadsOnly,
    openedKey,
    statusFilter,
    searchQuery
  }: {
    unreadsOnly: boolean
    openedKey: string | null
    statusFilter: ActivityInboxStatusFilter
    searchQuery: string
  }
): ActivityInboxEntry[] {
  const searchWords = toSearchWords(searchQuery)
  return entries.filter((entry) => {
    if (unreadsOnly && !isListedUnderUnreads(entry, openedKey)) {
      return false
    }
    return (
      matchesActivityInboxStatusFilter(entry, statusFilter) &&
      matchesActivityInboxSearch(entry, searchWords)
    )
  })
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
  if (entry.kind === 'access' || entry.kind === 'item' || entry.kind === 'question') {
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
    case 'question':
      // The row shows the context as plain text, so match that as well as the raw markdown.
      return includesAllWords(searchWords, [
        botItemAskText(entry.question.ask),
        entry.question.ask.context ? markdownPlainText(entry.question.ask.context) : null,
        formatAgentTypeLabel(entry.question.agentType),
        entry.where
      ])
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
