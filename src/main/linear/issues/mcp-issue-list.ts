import { LINEAR_ISSUE_API_PAGE_SIZE_MAX } from '#shared/linear/issue-read-limits'
import type {
  LinearMcpIssueListRequest,
  LinearMcpIssueListResult
} from '../../../shared/linear/mcp-issue-list'
import {
  getClients,
  getStatus,
  type LinearClientForWorkspace
} from '../accounts/linear-account-client'
import { withLinearRead } from './context/issue-context-resolution'
import { linearNotConnectedError } from './context/linear-not-connected-error'
import {
  getFanoutClientEntries,
  workspaceFailure,
  type WorkspaceReadFailure
} from './context/workspace-read-fanout'
import {
  ISSUE_FIELDS,
  mapIssue,
  type RawIssue,
  type RawRelationsResponse
} from './context/issue-context-graphql'
import { mapIssueRelations } from './context/issue-context-relations'
import { linearError } from './context/linear-access-errors'
import { linearConnectionHasNextPage } from './context/linear-connection-pages'
import { resolveWorkspaceSelector } from './context/workspace-selector-resolution'
import { encodeIssueListCursor, resolveIssueListCursor } from './mcp-issue-list-cursor'
import { buildIssueFilter } from './mcp-issue-list-filter'
import { linearUncappedReadDeadline } from '../requests/linear-read-budget'

// Without --limit, page until completion or safety bounds; return truncation before the CLI RPC deadline.
const LIST_ISSUES_MAX_PAGES = 200

// The two nested connections add to the cost of labels(first: 50) on each issue.
const RELATIONS_PAGE_SIZE = 25
const RELATIONS_FIELDS = `
  relations(first: 8) {
    nodes { id type relatedIssue { id identifier title url } }
    pageInfo { hasNextPage }
  }
  inverseRelations(first: 8) {
    nodes { id type issue { id identifier title url } }
    pageInfo { hasNextPage }
  }
`

type RawListIssue = RawIssue & NonNullable<RawRelationsResponse['issue']>

type RawListIssuesResponse = {
  issues?: {
    nodes?: RawListIssue[]
    pageInfo?: { hasNextPage?: boolean; endCursor?: string | null }
  } | null
}

type WorkspaceIssuePage = {
  issues: LinearMcpIssueListResult['issues']
  hasMore: boolean
  nextCursor?: string
}

// A null limit removes the caller cap; deadline and page bounds still apply.
type IssueListReadBudget = { limit: number | null; deadline: number }

function listIssuesQuery(includeRelations: boolean): string {
  return `
  query OrcaLinearListIssues(
    $first: Int!
    $after: String
    $filter: IssueFilter
    $orderBy: PaginationOrderBy
    $includeArchived: Boolean
  ) {
    issues(
      first: $first
      after: $after
      filter: $filter
      orderBy: $orderBy
      includeArchived: $includeArchived
    ) {
      nodes { ${ISSUE_FIELDS}${includeRelations ? RELATIONS_FIELDS : ''} }
      pageInfo { hasNextPage endCursor }
    }
  }
`
}

function listIssueRelations(issue: RawListIssue) {
  // A missing inbound connection must not make an issue look unblocked.
  if (!Array.isArray(issue.relations?.nodes) || !Array.isArray(issue.inverseRelations?.nodes)) {
    throw linearError('linear_partial', 'Linear omitted issue relations from the list response.')
  }
  const outboundMore = linearConnectionHasNextPage(issue.relations)
  const inboundMore = linearConnectionHasNextPage(issue.inverseRelations)
  return {
    relations: mapIssueRelations(issue.relations.nodes, issue.inverseRelations.nodes),
    relationsMeta: { hasMore: outboundMore || inboundMore }
  }
}

export async function listMcpIssues(
  request: LinearMcpIssueListRequest
): Promise<LinearMcpIssueListResult> {
  const pagination = resolveIssueListCursor(request)
  const limit = resolveLimit(request.limit)
  const orderBy = request.orderBy ?? 'updatedAt'
  const { entries, failures: entryFailures } = await getIssueListEntries(pagination.workspaceId)
  if (entries.length === 0) {
    if (entryFailures[0]) {
      throw entryFailures[0].error
    }
    throw linearNotConnectedError()
  }
  const pagedRequest = {
    ...request,
    cursor: pagination.linearCursor,
    workspaceId: pagination.workspaceId
  }
  // Share one deadline across fan-out so workspace count cannot multiply the budget.
  const deadline = linearUncappedReadDeadline()
  const { pages, failures } = await readIssueListWorkspaces(
    entries,
    pagedRequest,
    { limit, deadline },
    orderBy,
    entryFailures
  )
  const issues = pages.flatMap((page) => page.issues)
  let hasMore = pages.some((page) => page.hasMore)

  issues.sort((left, right) => compareIssues(left, right, orderBy))
  if (limit !== null && issues.length > limit) {
    hasMore = true
    issues.length = limit
  }
  const workspaceId = pagination.workspaceId === 'all' ? 'all' : entries[0].workspace.id
  return {
    issues,
    truncated: hasMore,
    meta: {
      limit,
      returned: issues.length,
      hasMore,
      ...(hasMore && workspaceId !== 'all' && pages.length === 1 && pages[0].nextCursor
        ? { nextCursor: encodeIssueListCursor(workspaceId, pages[0].nextCursor) }
        : {}),
      orderBy,
      workspaceId,
      partial: failures.length > 0,
      workspaceErrors: failures.map(({ workspace, code, message }) => ({
        workspace,
        code,
        message
      }))
    }
  }
}

async function getIssueListEntries(workspaceId?: (string & {}) | 'all'): Promise<{
  entries: LinearClientForWorkspace[]
  failures: WorkspaceReadFailure[]
}> {
  if (workspaceId === 'all') {
    return getFanoutClientEntries()
  }
  if (workspaceId) {
    resolveWorkspaceSelector({ workspaceId }, (await getStatus()).workspaces ?? [])
  }
  return { entries: await getClients(workspaceId), failures: [] }
}

async function readIssueListWorkspaces(
  entries: LinearClientForWorkspace[],
  request: LinearMcpIssueListRequest,
  budget: IssueListReadBudget,
  orderBy: 'createdAt' | 'updatedAt',
  initialFailures: WorkspaceReadFailure[]
): Promise<{ pages: WorkspaceIssuePage[]; failures: WorkspaceReadFailure[] }> {
  if (request.workspaceId !== 'all') {
    return {
      pages: [await readIssueListWorkspace(entries[0], request, budget, orderBy)],
      failures: []
    }
  }

  const settled = await Promise.allSettled(
    entries.map((entry) => readIssueListWorkspace(entry, request, budget, orderBy))
  )
  const pages: WorkspaceIssuePage[] = []
  const failures = [...initialFailures]
  for (let index = 0; index < settled.length; index += 1) {
    const result = settled[index]
    if (result.status === 'fulfilled') {
      pages.push(result.value)
      continue
    }
    failures.push(workspaceFailure(entries[index].workspace, result.reason))
  }
  if (pages.length === 0 && failures.length === entries.length + initialFailures.length) {
    throw failures[0].error
  }
  return { pages, failures }
}

async function readIssueListWorkspace(
  entry: LinearClientForWorkspace,
  request: LinearMcpIssueListRequest,
  { limit, deadline }: IssueListReadBudget,
  orderBy: 'createdAt' | 'updatedAt'
): Promise<WorkspaceIssuePage> {
  const filter = buildIssueFilter(request)
  const query = listIssuesQuery(request.relations === true)
  const pageSize = request.relations ? RELATIONS_PAGE_SIZE : LINEAR_ISSUE_API_PAGE_SIZE_MAX
  const issues: WorkspaceIssuePage['issues'] = []
  let after = request.cursor
  let hasMore = false
  let nextCursor: string | undefined
  for (let page = 0; page < LIST_ISSUES_MAX_PAGES; page += 1) {
    const first = limit === null ? pageSize : Math.min(limit - issues.length, pageSize)
    // Each page takes its own concurrency slot so a long walk cannot starve other reads.
    const connection = await withLinearRead(entry, async () => {
      const raw = await entry.client.client.rawRequest<
        RawListIssuesResponse,
        Record<string, unknown>
      >(query, {
        first,
        after,
        filter,
        orderBy,
        includeArchived: request.includeArchived ?? false
      })
      return raw.data?.issues
    })
    for (const issue of connection?.nodes ?? []) {
      issues.push({
        ...mapIssue(issue),
        ...(request.relations ? listIssueRelations(issue) : {}),
        workspace: { id: entry.workspace.id, name: entry.workspace.organizationName }
      })
    }
    hasMore = linearConnectionHasNextPage(connection)
    nextCursor = connection?.pageInfo?.endCursor ?? undefined
    if (!hasMore || !nextCursor) {
      break
    }
    if (limit !== null && issues.length >= limit) {
      break
    }
    if (Date.now() >= deadline) {
      break
    }
    after = nextCursor
  }
  return { issues, hasMore, nextCursor }
}

function resolveLimit(limit: number | undefined): number | null {
  return limit === undefined ? null : Math.max(1, Math.floor(limit))
}

function compareIssues(
  left: LinearMcpIssueListResult['issues'][number],
  right: LinearMcpIssueListResult['issues'][number],
  orderBy: 'createdAt' | 'updatedAt'
): number {
  return (right[orderBy] ?? '').localeCompare(left[orderBy] ?? '')
}
