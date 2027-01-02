import { LINEAR_BLOCKING_RELATIONS } from '../issues/linear-blocking-relations'

// Why: agent listings read every page, so they skip the heavy fields they never return.
const orcaProjectSummaryFields = (listSize?: number): string => `
  id
  slugId
  name
  url
  color
  icon
  updatedAt
  status {
    id
    name
    type
    color
  }
  teams(first: ${listSize ?? 10}) {
    nodes {
      id
      name
      key
    }
  }
`

const orcaProjectExtraFields = (listSize?: number): string => `
  description
  content
  health
  priority
  priorityLabel
  progress
  scope
  issueCountHistory
  completedIssueCountHistory
  startDate
  targetDate
  createdAt
  completedAt
  canceledAt
  startedAt
  lead {
    id
    displayName
    avatarUrl
  }
  members(first: ${listSize ?? 10}) {
    nodes {
      id
      displayName
      avatarUrl
    }
  }
  labels(first: ${listSize ?? 20}) {
    nodes {
      id
      name
      color
    }
  }
`

export const ORCA_PROJECT_FIELDS = `
  ${orcaProjectSummaryFields()}
  ${orcaProjectExtraFields()}
`

const ORCA_PROJECT_LIST_FIELDS = `
  ${orcaProjectSummaryFields()}
  ... @include(if: $detail) {
    ${orcaProjectExtraFields()}
  }
`

// One project can afford its full lists; in a page of projects each would be multiplied.
const PROJECT_DETAIL_LIST_SIZE = 100

export const ORCA_PROJECT_DETAIL_FIELDS = `
  ${orcaProjectSummaryFields(PROJECT_DETAIL_LIST_SIZE)}
  ${orcaProjectExtraFields(PROJECT_DETAIL_LIST_SIZE)}
  projectMilestones(first: ${PROJECT_DETAIL_LIST_SIZE}) {
    nodes {
      id
      name
      status
      targetDate
      progress
    }
  }
  externalLinks(first: ${PROJECT_DETAIL_LIST_SIZE}) {
    nodes {
      id
      label
      url
    }
  }
  lastUpdate {
    id
    body
    health
    url
    createdAt
    updatedAt
    user {
      id
      displayName
      avatarUrl
    }
  }
`

export const ORCA_ISSUE_FIELDS = `
  id
  identifier
  title
  branchName
  description
  url
  priority
  estimate
  dueDate
  updatedAt
  labelIds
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
  assignee {
    id
    displayName
    avatarUrl
  }
  ${LINEAR_BLOCKING_RELATIONS}
  labels(first: 50) {
    nodes {
      id
      name
    }
  }
`

export const PROJECTS_QUERY = `
  query OrcaLinearProjects(
    $first: Int
    $after: String
    $filter: ProjectFilter
    $orderBy: PaginationOrderBy
    $detail: Boolean = true
  ) {
    projects(first: $first, after: $after, filter: $filter, orderBy: $orderBy) {
      nodes {
        ${ORCA_PROJECT_LIST_FIELDS}
      }
      pageInfo {
        hasNextPage
        endCursor
      }
    }
  }
`

export const SEARCH_PROJECTS_QUERY = `
  query OrcaLinearProjectSearch(
    $term: String!
    $first: Int
    $after: String
    $detail: Boolean = true
  ) {
    searchProjects(term: $term, first: $first, after: $after) {
      nodes {
        ${ORCA_PROJECT_LIST_FIELDS}
      }
      pageInfo {
        hasNextPage
        endCursor
      }
    }
  }
`

export const PROJECT_QUERY = `
  query OrcaLinearProject($id: String!) {
    project(id: $id) {
      ${ORCA_PROJECT_DETAIL_FIELDS}
    }
  }
`

export const CREATE_PROJECT_MUTATION = `
  mutation OrcaLinearProjectCreate($input: ProjectCreateInput!) {
    projectCreate(input: $input) {
      success
      project {
        ${ORCA_PROJECT_DETAIL_FIELDS}
      }
    }
  }
`

export const PROJECT_ISSUES_QUERY = `
  query OrcaLinearProjectIssues(
    $id: String!,
    $first: Int,
    $after: String,
    $orderBy: PaginationOrderBy
  ) {
    project(id: $id) {
      issues(first: $first, after: $after, orderBy: $orderBy) {
        nodes {
          ${ORCA_ISSUE_FIELDS}
        }
        pageInfo {
          hasNextPage
          endCursor
        }
      }
    }
  }
`

export const PROJECT_TEAMS_QUERY = `
  query OrcaLinearProjectTeams($id: String!, $first: Int, $after: String) {
    project(id: $id) {
      teams(first: $first, after: $after) {
        nodes {
          id
          name
          key
        }
        pageInfo {
          hasNextPage
          endCursor
        }
      }
    }
  }
`
