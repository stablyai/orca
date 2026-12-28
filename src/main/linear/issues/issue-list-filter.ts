import {
  isEmptyLinearIssueAttributeFilter,
  type LinearIssueAttributeFilter
} from '../../../shared/linear/issue-attribute-filter'
import { LINEAR_CLOSED_STATE_TYPES } from '../../../shared/linear/issue-types'
import type { LinearListFilter } from './linear-issue-listing'

// Structural SDK filter subset; merge facets before pagination so hasMore describes the filtered set.

export type LinearGraphQLIssueFilter = {
  state?: {
    type?: { nin?: string[]; in?: string[] }
    id?: { in?: string[] }
  }
  team?: { id?: { eq?: string; in?: string[] } }
  priority?: { in?: number[] }
  assignee?: { null?: boolean; id?: { eq?: string } }
  labels?: { some?: { id?: { in?: string[] } } }
  project?: { id?: { in?: string[] } }
}

const ACTIVE_STATE_FILTER: LinearGraphQLIssueFilter = {
  state: { type: { nin: [...LINEAR_CLOSED_STATE_TYPES] } }
}
const COMPLETED_STATE_FILTER: LinearGraphQLIssueFilter = {
  state: { type: { in: [...LINEAR_CLOSED_STATE_TYPES] } }
}

function listFilterForState(filter: LinearListFilter): LinearGraphQLIssueFilter | undefined {
  if (filter === 'assigned' || filter === 'created' || filter === 'open') {
    return ACTIVE_STATE_FILTER
  }
  if (filter === 'completed') {
    return COMPLETED_STATE_FILTER
  }
  return undefined
}

function attributeFacetFilter(
  attributeFilter: LinearIssueAttributeFilter | null | undefined
): LinearGraphQLIssueFilter | undefined {
  if (!attributeFilter || isEmptyLinearIssueAttributeFilter(attributeFilter)) {
    return undefined
  }

  const next: LinearGraphQLIssueFilter = {}

  if (attributeFilter.stateIds.length > 0) {
    next.state = { id: { in: attributeFilter.stateIds } }
  }

  if (attributeFilter.priorities.length > 0) {
    next.priority = { in: attributeFilter.priorities }
  }

  if (attributeFilter.assignee?.kind === 'unassigned') {
    next.assignee = { null: true }
  } else if (attributeFilter.assignee?.kind === 'user') {
    next.assignee = { id: { eq: attributeFilter.assignee.id } }
  }

  if (attributeFilter.labelIds.length > 0) {
    // Collection some expresses any-of label membership.
    next.labels = { some: { id: { in: attributeFilter.labelIds } } }
  }

  if (attributeFilter.projectIds?.length) {
    next.project = { id: { in: attributeFilter.projectIds } }
  }

  return Object.keys(next).length > 0 ? next : undefined
}

function mergeIssueFilters(
  ...parts: (LinearGraphQLIssueFilter | undefined)[]
): LinearGraphQLIssueFilter | undefined {
  const defined = parts.filter((part): part is LinearGraphQLIssueFilter => part !== undefined)
  if (defined.length === 0) {
    return undefined
  }
  if (defined.length === 1) {
    return defined[0]
  }

  const merged: LinearGraphQLIssueFilter = {}
  for (const part of defined) {
    if (part.state) {
      // Preserve both preset state.type and attribute state.id constraints.
      merged.state = { ...merged.state, ...part.state }
    }
    if (part.team) {
      merged.team = part.team
    }
    if (part.priority) {
      merged.priority = part.priority
    }
    if (part.assignee) {
      merged.assignee = part.assignee
    }
    if (part.labels) {
      merged.labels = part.labels
    }
    if (part.project) {
      merged.project = part.project
    }
  }
  return merged
}

export function buildLinearListIssueFilter(options: {
  filter: LinearListFilter
  teamId?: string
  teamIds?: string[]
  attributeFilter?: LinearIssueAttributeFilter | null
}): LinearGraphQLIssueFilter | undefined {
  const stateFilter = listFilterForState(options.filter)
  const teamId = {
    ...(options.teamId ? { eq: options.teamId } : {}),
    ...(options.teamIds?.length ? { in: options.teamIds } : {})
  }
  const teamFilter = teamId.eq || teamId.in ? { team: { id: teamId } } : undefined
  const attributes = attributeFacetFilter(options.attributeFilter)
  return mergeIssueFilters(stateFilter, teamFilter, attributes)
}
