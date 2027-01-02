import type {
  DashboardCard,
  DashboardCardReview
} from '../../../../../shared/agent-status/presentation/dashboard-snapshot'
import { formatAgentTypeLabel } from '../../../../../shared/agent-status/presentation/agent-type-label'
import { foldSearchText } from '#shared/locale-lowercase-index'
import {
  composeQuickOpenText,
  type ComposedSearchQuery,
  toComposedSearchQuery
} from '../../../../../shared/quick-open/quick-open-path-search'

export type DashboardReviewFilter = DashboardCardReview['state'] | 'none'

export type DashboardFilters = {
  projects: string[]
  workspaceStatuses: string[]
  reviewStates: DashboardReviewFilter[]
}

export const EMPTY_DASHBOARD_FILTERS: DashboardFilters = {
  projects: [],
  workspaceStatuses: [],
  reviewStates: []
}

export function activeDashboardFilterCount(filters: DashboardFilters): number {
  return filters.projects.length + filters.workspaceStatuses.length + filters.reviewStates.length
}

const searchTextByCard = new WeakMap<DashboardCard, string>()
function cardSearchText(card: DashboardCard): string {
  const cached = searchTextByCard.get(card)
  if (cached !== undefined) {
    return cached
  }
  const text = foldSearchText(
    [
      card.worktreeName,
      card.repoName,
      card.agentType,
      card.conversationName,
      card.task,
      card.lastUserMessage,
      card.lastAgentMessage,
      card.askSummary,
      card.review ? `#${card.review.number}` : '',
      ...(card.subagents?.map((subagent) => subagent.name) ?? []),
      // Last, so queries spanning adjacent fields keep matching.
      formatAgentTypeLabel(card.agentType, '')
    ]
      .filter(Boolean)
      .join(' ')
  )
  searchTextByCard.set(card, text)
  return text
}

// Composed lazily per card so ASCII queries pay nothing and later keystrokes reuse it.
const composedSearchTextByCard = new WeakMap<DashboardCard, string>()
function cardComposedSearchText(card: DashboardCard): string {
  let composed = composedSearchTextByCard.get(card)
  if (composed === undefined) {
    composed = composeQuickOpenText(cardSearchText(card))
    composedSearchTextByCard.set(card, composed)
  }
  return composed
}

const SEARCH_WORD_SEPARATOR = /\s+/
let lastQueryLower = ''
let lastQueryWords: readonly ComposedSearchQuery[] = []

function getQueryWords(queryLower: string): readonly ComposedSearchQuery[] {
  if (queryLower === lastQueryLower) {
    return lastQueryWords
  }
  const words = [...new Set(queryLower.split(SEARCH_WORD_SEPARATOR))]
    .filter(Boolean)
    .map(toComposedSearchQuery)
  lastQueryLower = queryLower
  lastQueryWords = words
  return words
}

function matchesDashboardSearch(card: DashboardCard, query: ComposedSearchQuery): boolean {
  if (query.lower.length === 0) {
    return true
  }
  const words = getQueryWords(query.lower)
  const text = cardSearchText(card)
  return words.every(
    (word) =>
      text.includes(word.lower) ||
      (word.composed !== null && cardComposedSearchText(card).includes(word.composed))
  )
}

export function matchesDashboardCard(
  card: DashboardCard,
  query: ComposedSearchQuery,
  filters: DashboardFilters
): boolean {
  const reviewState = card.review?.state ?? (card.hasReview ? null : 'none')
  return (
    matchesDashboardSearch(card, query) &&
    (filters.projects.length === 0 || filters.projects.includes(card.repoId)) &&
    (filters.workspaceStatuses.length === 0 ||
      (card.workspaceStatusId !== undefined &&
        filters.workspaceStatuses.includes(card.workspaceStatusId))) &&
    (filters.reviewStates.length === 0 ||
      (reviewState !== null && filters.reviewStates.includes(reviewState)))
  )
}

export function toggleDashboardFilter<T extends string>(values: T[], value: T): T[] {
  return values.includes(value)
    ? values.filter((candidate) => candidate !== value)
    : [...values, value]
}
