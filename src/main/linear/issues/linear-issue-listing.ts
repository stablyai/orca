import { LINEAR_AUTHENTICATION_ERROR } from '../../../shared/secure-storage/integration-credential-errors'
import type { LinearIssue } from '../../../shared/linear/issue-types'
import type {
  LinearCollectionResult,
  LinearWorkspaceError,
  LinearWorkspaceSelection
} from '../../../shared/linear/workspace-types'
import {
  LINEAR_ISSUE_API_PAGE_SIZE_MAX,
  clampLinearIssueListLimit
} from '../../../shared/linear/issue-read-limits'
import { isEmptyLinearIssueAttributeFilter } from '../../../shared/linear/issue-attribute-filter'
import { errorMessage } from '../../../shared/errors/error-message'
import { chromiumNetError } from '../../network/chromium-net-error'
import { acquire, release } from '../requests/linear-request-concurrency'
import { clearToken } from '../accounts/linear-token-store'
import { isAuthError, type LinearClientForWorkspace } from '../accounts/linear-account-client'
import { getChosenClients } from '../accounts/linear-connection-choice'
import type {
  LinearIssueConnectionLoader,
  LinearIssueListOptions,
  LinearIssuePageRequest
} from './linear-issue-query-documents'
import {
  getListIssueConnectionLoader,
  getOldestIssueTime,
  mapRawIssueForWorkspace,
  sortAndLimitIssues,
  shouldThrowAuthError,
  sortLimitAndDescribeIssues
} from './linear-issue-query-support'
import { linearConnectionHasNextPage } from './context/linear-connection-pages'
import { listClaudeLinearIssues } from '../claude-mcp/claude-linear-source'
import { linearUncappedReadDeadline } from '../requests/linear-read-budget'

export type LinearListFilter = 'assigned' | 'created' | 'all' | 'completed' | 'open'

type LinearIssuePageResult = {
  items: LinearIssue[]
  hasMore: boolean
  endCursor?: string
}

type LinearIssueWorkspacePageState = {
  entry: LinearClientForWorkspace
  loadConnection: LinearIssueConnectionLoader
  items: LinearIssue[]
  hasMore: boolean
  canPage: boolean
  error?: LinearWorkspaceError
  after?: string
}

function linearWorkspaceError(
  entry: LinearClientForWorkspace,
  error: unknown
): LinearWorkspaceError {
  const message = isAuthError(error)
    ? LINEAR_AUTHENTICATION_ERROR
    : 'Unable to load Linear issues. Try again.'
  const lower = errorMessage(error).toLowerCase()
  const type: LinearWorkspaceError['type'] = isAuthError(error)
    ? 'auth'
    : lower.includes('rate limit') || lower.includes('429')
      ? 'rate_limited'
      : chromiumNetError(error) !== null ||
          lower.includes('network') ||
          lower.includes('timeout') ||
          lower.includes('fetch failed') ||
          lower.includes('econnreset') ||
          lower.includes('enotfound')
        ? 'network'
        : 'unknown'
  return {
    workspaceId: entry.workspace.id,
    workspaceName: entry.workspace.organizationName,
    type,
    message
  }
}

async function readIssueConnectionPage(
  entry: LinearClientForWorkspace,
  loadConnection: LinearIssueConnectionLoader,
  page: LinearIssuePageRequest
): Promise<LinearIssuePageResult> {
  const connection = await loadConnection(page)
  const nodes = connection?.nodes ?? []
  return {
    items: nodes.map((issue) => mapRawIssueForWorkspace(entry, issue)),
    hasMore: linearConnectionHasNextPage(connection),
    endCursor: connection?.pageInfo?.endCursor ?? undefined
  }
}

type LinearIssueReadBudget = { deadline: number; signal?: AbortSignal }

async function readListIssuesPageForState(
  state: LinearIssueWorkspacePageState,
  first: number,
  workspaceId: LinearWorkspaceSelection | null | undefined,
  { deadline, signal }: LinearIssueReadBudget
): Promise<void> {
  const previousCursor = state.after
  await acquire(signal)
  try {
    // A page admitted after the budget ran out stays unread; hasMore keeps the result truncated.
    if (Date.now() >= deadline) {
      state.hasMore = true
      state.canPage = false
      return
    }
    const page = await readIssueConnectionPage(
      state.entry,
      state.loadConnection,
      previousCursor ? { first, after: previousCursor } : { first }
    )
    state.items.push(...page.items)
    state.hasMore = page.hasMore
    state.after = page.endCursor
    state.canPage = Boolean(
      page.hasMore && page.endCursor && page.endCursor !== previousCursor && page.items.length > 0
    )
  } catch (error) {
    state.items = []
    state.hasMore = false
    state.canPage = false
    state.error = linearWorkspaceError(state.entry, error)
    if (isAuthError(error)) {
      await clearToken(state.entry.workspace.id)
      if (shouldThrowAuthError(workspaceId)) {
        throw new Error(LINEAR_AUTHENTICATION_ERROR)
      }
    } else {
      console.warn('[linear] listIssues failed:', error)
    }
  } finally {
    release()
  }
}

function findWorkspaceToPageForLimit(
  states: LinearIssueWorkspacePageState[],
  limit: number
): LinearIssueWorkspacePageState | undefined {
  const newestPageable = (candidates: LinearIssueWorkspacePageState[]) =>
    candidates.sort((a, b) => getOldestIssueTime(b.items) - getOldestIssueTime(a.items))[0]
  // Uncapped walks page every workspace; skip re-sorting everything collected so far.
  if (!Number.isFinite(limit)) {
    return newestPageable(states.filter((state) => state.canPage))
  }
  const merged = sortAndLimitIssues(
    states.flatMap((state) => state.items),
    limit
  )
  if (merged.length < limit) {
    return newestPageable(states.filter((state) => state.canPage))
  }

  const cutoff = new Date(merged[limit - 1].updatedAt).getTime()
  return newestPageable(
    states.filter((state) => state.canPage && getOldestIssueTime(state.items) > cutoff)
  )
}

function countSelectedIssuesOlderThanWorkspaceBoundary(
  states: LinearIssueWorkspacePageState[],
  stateToPage: LinearIssueWorkspacePageState,
  limit: number
): number {
  const boundary = getOldestIssueTime(stateToPage.items)
  return sortAndLimitIssues(
    states.flatMap((state) => state.items),
    limit
  ).filter((issue) => new Date(issue.updatedAt).getTime() < boundary).length
}

async function readListIssuePages(
  entries: LinearClientForWorkspace[],
  filter: LinearListFilter,
  limit: number,
  workspaceId: LinearWorkspaceSelection | null | undefined,
  budget: LinearIssueReadBudget,
  options?: LinearIssueListOptions
): Promise<LinearCollectionResult<LinearIssue>> {
  const states: LinearIssueWorkspacePageState[] = entries.map((entry) => ({
    entry,
    loadConnection: getListIssueConnectionLoader(entry, filter, options),
    items: [],
    hasMore: false,
    canPage: false
  }))
  const first = Math.min(LINEAR_ISSUE_API_PAGE_SIZE_MAX, limit)

  // Seed every workspace, then fetch only where unseen issues could alter the global updatedAt cutoff.
  await Promise.all(
    states.map((state) => readListIssuesPageForState(state, first, workspaceId, budget))
  )

  while (Date.now() < budget.deadline) {
    const nextState = findWorkspaceToPageForLimit(states, limit)
    if (!nextState) {
      break
    }
    const itemCount = states.reduce((count, state) => count + state.items.length, 0)
    const pageSize =
      itemCount < limit
        ? Math.min(LINEAR_ISSUE_API_PAGE_SIZE_MAX, limit - itemCount)
        : Math.min(
            LINEAR_ISSUE_API_PAGE_SIZE_MAX,
            Math.max(1, countSelectedIssuesOlderThanWorkspaceBoundary(states, nextState, limit))
          )
    await readListIssuesPageForState(nextState, pageSize, workspaceId, budget)
  }

  // A budget-stopped walk keeps only the span every unfinished workspace has covered.
  const coveredSince = Math.max(
    Number.NEGATIVE_INFINITY,
    ...states.filter((state) => state.hasMore).map((state) => getOldestIssueTime(state.items))
  )
  const limited = sortLimitAndDescribeIssues(
    states
      .flatMap((state) => state.items)
      .filter((issue) => new Date(issue.updatedAt).getTime() >= coveredSince),
    limit
  )
  return {
    items: limited.items,
    hasMore: states.some((state) => state.hasMore) || limited.clipped,
    errors: states.flatMap((state) => (state.error ? [state.error] : []))
  }
}

export async function listIssues(
  filter: LinearListFilter = 'assigned',
  limit: number | null = 20,
  workspaceId?: LinearWorkspaceSelection | null,
  options?: LinearIssueListOptions
): Promise<LinearCollectionResult<LinearIssue>> {
  // A null limit reads every page, bounded by the uncapped read budget.
  const effectiveLimit =
    limit === null ? Number.POSITIVE_INFINITY : clampLinearIssueListLimit(limit)
  const deadline = limit === null ? linearUncappedReadDeadline() : Number.POSITIVE_INFINITY
  const attributeFilter = options?.attributeFilter
  // Workspace-scoped facet IDs cannot safely fan out; reject before creating clients to avoid partial results.
  if (
    attributeFilter &&
    !isEmptyLinearIssueAttributeFilter(attributeFilter) &&
    workspaceId === 'all'
  ) {
    throw new Error(
      'Linear attribute filters require a concrete workspace; "all" workspaces is not supported.'
    )
  }
  const entries = await getChosenClients(workspaceId, options?.signal)
  if (entries.length === 0) {
    return listClaudeLinearIssues(
      { workspaceId, signal: options?.signal },
      filter,
      effectiveLimit,
      {
        attributeFilter,
        teamIds: options?.teamId ? [options.teamId] : options?.teamIds
      }
    )
  }

  return readListIssuePages(
    entries,
    filter,
    effectiveLimit,
    workspaceId,
    { deadline, signal: options?.signal },
    options
  )
}
