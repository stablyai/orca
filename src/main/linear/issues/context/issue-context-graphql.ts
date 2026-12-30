import { LINEAR_ISSUE_API_PAGE_SIZE_MAX } from '#shared/linear/issue-read-limits'
import type {
  LinearCollectionMeta,
  LinearIssueSummary,
  LinearSearchIssueSummary
} from '../../../../shared/linear/agent-result-types'
import { linearPriorityLabel } from '../../../../shared/linear/priority-label'
import { COMMENT_AUTHOR_FIELDS, type RawCommentActors } from '../linear-comment-author'

export type RawIssueResponse = {
  issue?: RawIssue | null
  searchIssues?: { nodes?: RawIssue[]; totalCount?: number }
}

export type RawIssue = {
  id: string
  identifier: string
  title: string
  url: string
  description?: string | null
  priority?: number | null
  estimate?: number | null
  dueDate?: string | null
  branchName?: string | null
  createdAt?: string | null
  updatedAt?: string | null
  state?: RawNamedEntity | null
  team?: (RawNamedEntity & { key?: string | null }) | null
  project?: RawNamedEntity | null
  cycle?: RawNamedEntity | null
  assignee?: RawUser | null
  creator?: RawUser | null
  labels?: { nodes?: RawNamedEntity[]; pageInfo?: RawPageInfo } | null
}

export type RawNamedEntity = {
  id?: string | null
  name?: string | null
  color?: string | null
  type?: string | null
}

export type RawUser = {
  id?: string | null
  displayName?: string | null
  avatarUrl?: string | null
}

export type RawPageInfo = {
  hasNextPage?: boolean
  endCursor?: string | null
}

export type RawCommentsResponse = {
  issue?: {
    comments?: {
      nodes?: (RawCommentActors & {
        id: string
        body?: string | null
        createdAt?: string | null
        updatedAt?: string | null
        parent?: { id?: string | null } | null
      })[]
      pageInfo?: RawPageInfo
    } | null
  } | null
}

export type RawChildIssue = RawIssue & {
  children?: RawChildrenConnection | null
}

export type RawChildrenConnection = {
  nodes?: RawChildIssue[]
  pageInfo?: RawPageInfo
}

export type RawChildrenResponse = {
  issue?: { children?: RawChildrenConnection | null } | null
}

export type RawAttachmentsResponse = {
  issue?: {
    attachments?: {
      nodes?: {
        id: string
        title?: string | null
        url?: string | null
        source?: string | null
        subtitle?: string | null
        createdAt?: string | null
      }[]
      pageInfo?: RawPageInfo
    } | null
  } | null
}

export type RawRelationNode = {
  id: string
  type?: string | null
  issue?: RawIssue | null
  relatedIssue?: RawIssue | null
}

export type RawRelationsResponse = {
  issue?: {
    relations?: {
      nodes?: RawRelationNode[]
      pageInfo?: RawPageInfo
    } | null
    inverseRelations?: {
      nodes?: RawRelationNode[]
      pageInfo?: RawPageInfo
    } | null
  } | null
}

const ISSUE_CORE_FIELDS = `
  id
  identifier
  title
  url
  description
  priority
  estimate
  dueDate
  branchName
  updatedAt
  state { name type color }
  team { id name key }
  project { id name color }
  assignee { id displayName avatarUrl }
  labels(first: 50) { nodes { id name } }
`

const ISSUE_AGENT_FIELDS = `
  createdAt
  state { id }
  team { color }
  cycle { id name }
  labels(first: 50) { nodes { color } pageInfo { hasNextPage } }
`

export const ISSUE_FIELDS = `
  ${ISSUE_CORE_FIELDS}
  ${ISSUE_AGENT_FIELDS}
`

const DRAWER_CHILDREN_FIELDS = `
  nodes { id identifier title url state { name type color } }
  pageInfo { hasNextPage endCursor }
`

export const ISSUE_QUERY = `
  query OrcaAgentLinearIssue($id: String!, $includeDrawerFields: Boolean = false) {
    issue(id: $id) {
      ${ISSUE_CORE_FIELDS}
      ... @skip(if: $includeDrawerFields) {
        creator { id displayName avatarUrl }
        ${ISSUE_AGENT_FIELDS}
      }
      project @include(if: $includeDrawerFields) { url }
      state @include(if: $includeDrawerFields) { position }
      children(first: ${LINEAR_ISSUE_API_PAGE_SIZE_MAX}) @include(if: $includeDrawerFields) {
        ${DRAWER_CHILDREN_FIELDS}
      }
      attachments(first: 50) @include(if: $includeDrawerFields) {
        nodes { id title url subtitle }
        pageInfo { hasNextPage endCursor }
      }
    }
  }
`

export const DRAWER_CHILDREN_QUERY = `
  query OrcaLinearDrawerChildren($id: String!, $first: Int, $after: String) {
    issue(id: $id) {
      children(first: $first, after: $after) {
        ${DRAWER_CHILDREN_FIELDS}
      }
    }
  }
`

export const SEARCH_QUERY = `
  query OrcaAgentLinearSearch($term: String!, $first: Int) {
    searchIssues(term: $term, first: $first) {
      nodes {
        ${ISSUE_FIELDS}
      }
      totalCount
    }
  }
`

export const COMMENTS_QUERY = `
  query OrcaAgentLinearIssueComments($id: String!, $first: Int, $after: String) {
    issue(id: $id) {
      comments(first: $first, after: $after) {
        nodes {
          id
          body
          createdAt
          updatedAt
          parent { id }
          ${COMMENT_AUTHOR_FIELDS}
        }
        pageInfo { hasNextPage endCursor }
      }
    }
  }
`

// Full issue fields include 50 labels; 100 projected issues leave room below the 10,000-point limit.
export function childrenPageSize(depth: number): number {
  return Math.min(50, Math.floor(100 / depth))
}

export function CHILDREN_QUERY(depth: number): string {
  let fields = ISSUE_FIELDS
  for (let level = 1; level < depth; level += 1) {
    fields = `${ISSUE_FIELDS}
      children(first: 1) {
        nodes { ${fields} }
        pageInfo { hasNextPage endCursor }
      }`
  }
  return `
    query OrcaAgentLinearIssueChildren($id: String!, $first: Int!, $after: String) {
      issue(id: $id) {
        children(first: $first, after: $after) {
          nodes { ${fields} }
          pageInfo { hasNextPage endCursor }
        }
      }
    }
  `
}

export const ATTACHMENTS_QUERY = `
  query OrcaAgentLinearIssueAttachments($id: String!, $first: Int, $after: String) {
    issue(id: $id) {
      attachments(first: $first, after: $after) {
        nodes { id title url source subtitle createdAt }
        pageInfo { hasNextPage endCursor }
      }
    }
  }
`

export const RELATIONS_QUERY = `
  query OrcaAgentLinearIssueRelations($id: String!, $first: Int, $after: String) {
    issue(id: $id) {
      relations(first: $first, after: $after) {
        nodes {
          id
          type
          relatedIssue { id identifier title url }
        }
        pageInfo { hasNextPage endCursor }
      }
    }
  }
`

export const INVERSE_RELATIONS_QUERY = `
  query OrcaAgentLinearIssueInverseRelations($id: String!, $first: Int, $after: String) {
    issue(id: $id) {
      inverseRelations(first: $first, after: $after) {
        nodes {
          id
          type
          issue { id identifier title url }
          relatedIssue { id identifier title url }
        }
        pageInfo { hasNextPage endCursor }
      }
    }
  }
`

export function mapIssue(issue: RawIssue): LinearIssueSummary {
  return {
    id: issue.id,
    identifier: issue.identifier,
    title: issue.title,
    url: issue.url,
    description: issue.description,
    state: issue.state ?? null,
    team: issue.team ?? null,
    project: issue.project ?? null,
    cycle: issue.cycle ?? null,
    assignee: issue.assignee ?? null,
    creator: issue.creator,
    labels: issue.labels?.nodes ?? [],
    priority: issue.priority,
    priorityLabel: linearPriorityLabel(issue.priority),
    estimate: issue.estimate,
    dueDate: issue.dueDate,
    branchName: issue.branchName,
    createdAt: issue.createdAt,
    updatedAt: issue.updatedAt
  }
}

export function pickSearchIssue(
  issue: LinearIssueSummary
): Omit<LinearSearchIssueSummary, 'workspace'> {
  return {
    id: issue.id,
    identifier: issue.identifier,
    title: issue.title,
    url: issue.url,
    state: issue.state,
    team: issue.team,
    project: issue.project,
    assignee: issue.assignee,
    priority: issue.priority,
    priorityLabel: issue.priorityLabel,
    estimate: issue.estimate,
    dueDate: issue.dueDate,
    updatedAt: issue.updatedAt
  }
}

export function collectionMeta(
  returned: number,
  cap: number,
  hasMore?: boolean
): LinearCollectionMeta {
  return {
    returned,
    cap,
    capReached: returned >= cap || hasMore === true,
    ...(hasMore !== undefined ? { hasMore } : {})
  }
}
