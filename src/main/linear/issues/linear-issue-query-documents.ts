import { LINEAR_BLOCKING_RELATIONS, type LinearRelationFields } from './linear-blocking-relations'
import type { LinearIssueAttributeFilter } from '../../../shared/linear/issue-attribute-filter'
import { COMMENT_AUTHOR_FIELDS, type RawCommentActors } from './linear-comment-author'
import type { LinearIssueWriteRecord } from './linear-issue-write-support'

export type LinearIssueListOptions = {
  teamId?: string
  teamIds?: string[]
  attributeFilter?: LinearIssueAttributeFilter | null
  /** Skip description and labels when the caller only returns summaries. */
  summaryOnly?: boolean
  /** Return an error for each workspace whose saved login cannot be read ("all" only). */
  reportUnreadableWorkspaces?: boolean
  signal?: AbortSignal
}

export type LinearIssueNode = LinearRelationFields & {
  id: string
  identifier: string
  title: string
  branchName?: string | null
  description?: string | null
  url: string
  dueDate?: string | null
  estimate?: number | null
  priority: number
  createdAt?: string | null
  updatedAt: string
  labelIds?: string[] | null
  state?: {
    name?: string | null
    type?: string | null
    color?: string | null
    position?: number | null
  } | null
  team?: {
    id?: string | null
    name?: string | null
    key?: string | null
  } | null
  project?: {
    id: string
    name: string
    url?: string | null
    color?: string | null
  } | null
  assignee?: {
    id: string
    displayName: string
    avatarUrl?: string | null
  } | null
  labels?: {
    nodes?: { id: string; name: string }[]
  } | null
}

export type LinearIssueConnectionResponse = {
  searchIssues?: { nodes?: LinearIssueNode[] }
  issues?: LinearIssueConnection
  viewer?: {
    assignedIssues?: LinearIssueConnection
    createdIssues?: LinearIssueConnection
  }
}

export type LinearIssueConnection = {
  nodes?: LinearIssueNode[]
  pageInfo?: {
    hasNextPage?: boolean
    endCursor?: string | null
  }
}

export type LinearRawVariables = Record<string, unknown>
export type LinearIssuePageRequest = {
  first: number
  after?: string
}
export type LinearIssueConnectionLoader = (
  page: LinearIssuePageRequest
) => Promise<LinearIssueConnection | null | undefined>
const LINEAR_ISSUE_SUMMARY_FIELDS = `
  id
  identifier
  title
  url
  dueDate
  priority
  estimate
  createdAt
  updatedAt
  state {
    name
    type
    color
    position
  }
  team {
    id
    name
    key
  }
  project {
    id
    name
    url
    color
  }
  assignee {
    id
    displayName
    avatarUrl
  }
`

const LINEAR_ISSUE_EXTRA_FIELDS = `
  branchName
  description
  labelIds
  ${LINEAR_BLOCKING_RELATIONS}
  labels(first: 50) {
    nodes {
      id
      name
    }
  }
`

export const LINEAR_ISSUE_NODE_FIELDS = `
  ${LINEAR_ISSUE_SUMMARY_FIELDS}
  ${LINEAR_ISSUE_EXTRA_FIELDS}
`

// Why: agent listings read every page, so they skip the heavy fields they never return.
const LINEAR_ISSUE_LIST_FIELDS = `
  ${LINEAR_ISSUE_SUMMARY_FIELDS}
  ... @include(if: $detail) {
    ${LINEAR_ISSUE_EXTRA_FIELDS}
  }
`

export const SEARCH_ISSUES_QUERY = `
  query OrcaLinearIssueSearch($term: String!, $first: Int, $filter: IssueFilter) {
    searchIssues(term: $term, first: $first, filter: $filter) {
      nodes {
        ${LINEAR_ISSUE_NODE_FIELDS}
      }
    }
  }
`

export const ALL_ISSUES_QUERY = `
  query OrcaLinearIssues(
    $first: Int,
    $after: String,
    $filter: IssueFilter,
    $orderBy: PaginationOrderBy,
    $detail: Boolean = true
  ) {
    issues(first: $first, after: $after, filter: $filter, orderBy: $orderBy) {
      nodes {
        ${LINEAR_ISSUE_LIST_FIELDS}
      }
      pageInfo {
        hasNextPage
        endCursor
      }
    }
  }
`

export const VIEWER_ASSIGNED_ISSUES_QUERY = `
  query OrcaLinearViewerAssignedIssues(
    $first: Int,
    $after: String,
    $filter: IssueFilter,
    $orderBy: PaginationOrderBy,
    $detail: Boolean = true
  ) {
    viewer {
      assignedIssues(first: $first, after: $after, filter: $filter, orderBy: $orderBy) {
        nodes {
          ${LINEAR_ISSUE_LIST_FIELDS}
        }
        pageInfo {
          hasNextPage
          endCursor
        }
      }
    }
  }
`

export const VIEWER_CREATED_ISSUES_QUERY = `
  query OrcaLinearViewerCreatedIssues(
    $first: Int,
    $after: String,
    $filter: IssueFilter,
    $orderBy: PaginationOrderBy,
    $detail: Boolean = true
  ) {
    viewer {
      createdIssues(first: $first, after: $after, filter: $filter, orderBy: $orderBy) {
        nodes {
          ${LINEAR_ISSUE_LIST_FIELDS}
        }
        pageInfo {
          hasNextPage
          endCursor
        }
      }
    }
  }
`

export const AGENT_ISSUE_WRITE_FIELDS = `
  id
  identifier
  title
  description
  url
  team { id key name }
  state { id name }
  parent { id identifier }
  project { id name }
  assignee { id displayName }
  priority
  estimate
  dueDate
  labelIds
  labels(first: 50) { nodes { id name } }
`

export const ISSUE_BY_UUID_QUERY = `
  query OrcaLinearIssueByUuid($id: String!) {
    issue(id: $id) {
      ${AGENT_ISSUE_WRITE_FIELDS}
    }
  }
`

export const COMMENT_BY_UUID_QUERY = `
  query OrcaLinearCommentByUuid($id: String!) {
    comment(id: $id) {
      id
      url
      body
      parent { id }
      issue { id identifier url }
    }
  }
`

export const ATTACHMENT_BY_UUID_QUERY = `
  query OrcaLinearAttachmentByUuid($id: String!) {
    attachment(id: $id) {
      id
      title
      url
      issue { id identifier url }
    }
  }
`

// Fetch authors with comments to avoid SDK per-author requests holding the shared concurrency slot.
export const ISSUE_COMMENTS_QUERY = `
  query OrcaLinearIssueComments($id: String!, $first: Int, $after: String) {
    issue(id: $id) {
      comments(first: $first, after: $after) {
        nodes {
          id
          body
          createdAt
          ${COMMENT_AUTHOR_FIELDS}
        }
        pageInfo { hasNextPage endCursor }
      }
    }
  }
`

export type LinearIssueByUuidResponse = {
  issue?:
    | (Omit<LinearIssueWriteRecord, 'labels'> & {
        labels?: { nodes?: { id: string; name: string }[] } | null
      })
    | null
}

export type LinearCommentByUuidResponse = {
  comment?: {
    id: string
    url?: string | null
    body?: string | null
    parent?: { id?: string | null } | null
    issue?: { id?: string | null; identifier?: string | null; url?: string | null } | null
  } | null
}

export type LinearAttachmentByUuidResponse = {
  attachment?: {
    id: string
    title?: string | null
    url?: string | null
    issue?: { id?: string | null; identifier?: string | null; url?: string | null } | null
  } | null
}

export type LinearIssueCommentsResponse = {
  issue?: {
    comments?: {
      nodes?:
        | (RawCommentActors & {
            id: string
            body?: string | null
            createdAt?: string | null
          })[]
        | null
      pageInfo?: { hasNextPage?: boolean | null; endCursor?: string | null } | null
    } | null
  } | null
}
