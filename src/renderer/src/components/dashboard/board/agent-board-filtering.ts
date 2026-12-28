import type {
  DashboardCard,
  DashboardCardBot,
  DashboardCardReview
} from '../../../../../shared/agent-status/presentation/dashboard-snapshot'
import { formatAgentTypeLabel } from '../../../../../shared/agent-status/presentation/agent-type-label'
import {
  composeQuickOpenText,
  type ComposedSearchQuery
} from '../../../../../shared/quick-open/quick-open-path-search'

export type DashboardReviewFilter = DashboardCardReview['state'] | 'none'
export type DashboardBotFilter = 'all' | 'bots' | DashboardCardBot

export type DashboardFilters = {
  projects: string[]
  workspaceStatuses: string[]
  reviewStates: DashboardReviewFilter[]
  bot: DashboardBotFilter
}

export const EMPTY_DASHBOARD_FILTERS: DashboardFilters = {
  projects: [],
  workspaceStatuses: [],
  reviewStates: [],
  bot: 'all'
}

export function activeDashboardFilterCount(filters: DashboardFilters): number {
  return (
    filters.projects.length +
    filters.workspaceStatuses.length +
    filters.reviewStates.length +
    (filters.bot === 'all' ? 0 : 1)
  )
}

function matchesDashboardBot(card: DashboardCard, filter: DashboardBotFilter): boolean {
  switch (filter) {
    case 'all':
      return true
    case 'bots':
      return card.bot !== undefined
    default:
      return card.bot?.key === filter.key
  }
}

const searchTextByCard = new WeakMap<DashboardCard, string>()
function cardSearchText(card: DashboardCard): string {
  const cached = searchTextByCard.get(card)
  if (cached !== undefined) {
    return cached
  }
  const text = [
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
    .toLowerCase()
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

export function matchesDashboardCard(
  card: DashboardCard,
  query: ComposedSearchQuery,
  filters: DashboardFilters
): boolean {
  const reviewState = card.review?.state ?? (card.hasReview ? null : 'none')
  return (
    matchesDashboardBot(card, filters.bot) &&
    (query.lower.length === 0 ||
      cardSearchText(card).includes(query.lower) ||
      (query.composed !== null && cardComposedSearchText(card).includes(query.composed))) &&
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
