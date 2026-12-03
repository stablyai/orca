import type { LinearSearchResult } from '../../../../shared/linear/agent-result-types'
import { clampLinearSearchLimit } from '../../../../shared/linear/agent-access'
import type { LinearWorkspace } from '../../../../shared/linear/workspace-types'
import { acquire, release } from '../../requests/linear-request-concurrency'
import { clearToken } from '../../accounts/linear-token-store'
import {
  getClients,
  getPublicFileUrlClient,
  getStatus,
  isAuthError,
  type LinearClientForWorkspace
} from '../../accounts/linear-account-client'
import { ISSUE_QUERY, SEARCH_QUERY, mapIssue, pickSearchIssue } from './issue-context-graphql'
import type { RawIssueResponse } from './issue-context-graphql'
import {
  ISSUE_BY_UUID_QUERY,
  ISSUE_WRITE_TARGET_QUERY,
  type LinearIssueByUuidResponse
} from '../linear-issue-query-documents'
import { mapRawIssueWriteRecord, type LinearIssueWriteRecord } from '../linear-issue-write-support'
import { LinearAgentAccessError, linearError, toLinearAccessError } from './linear-access-errors'
import { linearNotConnectedError } from './linear-not-connected-error'
import {
  getExplicitClientEntries,
  getFanoutClientEntries,
  throwIfExplicitWorkspaceHasConnectedAlternatives,
  workspaceFailure,
  type WorkspaceReadFailure
} from './workspace-read-fanout'
import { sumSearchTotals, type WorkspaceSearchResult } from './linear-search-totals'
import { ambiguousWorkspace, resolveWorkspaceSelector } from './workspace-selector-resolution'

export type ResolvedIssue = {
  issue: ReturnType<typeof mapIssue>
  workspace: LinearWorkspace
  record?: LinearIssueWriteRecord
}

type SearchWorkspacePage = WorkspaceSearchResult & { hasMore: boolean }

export async function searchLinearIssuesForAgents(args: {
  query: string
  limit?: number
  workspaceId?: (string & {}) | 'all'
}): Promise<LinearSearchResult> {
  const limit = clampLinearSearchLimit(args.limit)
  const requested = args.workspaceId
  const workspaceId =
    requested && requested !== 'all'
      ? (resolveWorkspaceSelector({ workspaceId: requested }, await getConnectedWorkspaces())?.id ??
        requested)
      : requested
  const { entries, failures: entryFailures } = await (workspaceId === 'all'
    ? getFanoutClientEntries()
    : getExplicitClientEntries(workspaceId))
  if (entries.length === 0) {
    await throwIfExplicitWorkspaceHasConnectedAlternatives(workspaceId)
    if (entryFailures[0]) {
      throw entryFailures[0].error
    }
    throw linearNotConnectedError()
  }

  const perWorkspace = await readSearchWorkspaces(
    entries,
    args.query,
    limit,
    workspaceId,
    entryFailures
  )
  const merged = perWorkspace.results
    .flatMap((result) => result.issues)
    .sort((left, right) => Date.parse(right.updatedAt ?? '') - Date.parse(left.updatedAt ?? ''))
  const limited = merged.slice(0, limit)
  const limitReached =
    merged.length > limit || perWorkspace.results.some((result) => result.hasMore)
  return {
    issues: limited,
    truncated: limitReached,
    meta: {
      query: args.query,
      workspaceId,
      limit,
      returned: limited.length,
      ...(perWorkspace.total !== undefined ? { total: perWorkspace.total } : {}),
      limitReached,
      partial: perWorkspace.failures.length > 0,
      workspaceErrors: perWorkspace.failures.map(({ workspace, code, message }) => ({
        workspace,
        code,
        message
      }))
    }
  }
}

export async function resolveIssue(
  identifier: string,
  selectors: {
    workspaceId?: string | null
    organizationUrlKey?: string | null
    write?: 'reference' | 'record'
  },
  signal?: AbortSignal
): Promise<ResolvedIssue> {
  const workspace = resolveWorkspaceSelector(selectors, await getConnectedWorkspaces())
  const selection = workspace?.id ?? selectors.workspaceId ?? 'all'
  const { entries, failures: entryFailures } =
    selection === 'all'
      ? await getFanoutClientEntries(signal)
      : await getExplicitClientEntries(selection, signal)
  if (entries.length === 0) {
    await throwIfExplicitWorkspaceHasConnectedAlternatives(selection)
    if (entryFailures[0]) {
      throw entryFailures[0].error
    }
    throw linearNotConnectedError()
  }

  const results = await readIssueWorkspaces(
    entries,
    (entry) => readIssueWorkspace(entry, identifier, signal, selectors.write),
    selection,
    entryFailures,
    selectors.write !== undefined
  )

  if (results.length === 0) {
    throw linearError('linear_issue_not_found', `Linear issue ${identifier} was not found.`)
  }
  if (results.length > 1) {
    throw ambiguousWorkspace(
      results.map((result) => result.workspace),
      identifier
    )
  }
  return results[0]
}

export const getConnectedWorkspaces = async (): Promise<LinearWorkspace[]> =>
  (await getStatus()).workspaces ?? []

export async function getRequiredEntry(
  workspaceId: string,
  signal?: AbortSignal
): Promise<LinearClientForWorkspace> {
  const entry = (await getClients(workspaceId, signal))[0]
  if (!entry) {
    throw linearNotConnectedError()
  }
  return entry
}

export async function withLinearRead<T>(
  entry: LinearClientForWorkspace,
  read: () => Promise<T>,
  signal?: AbortSignal
): Promise<T> {
  await acquire(signal)
  try {
    signal?.throwIfAborted()
    return await read()
  } catch (error) {
    if (isAuthError(error)) {
      await clearToken(entry.workspace.id)
      throw linearError('linear_auth_expired', 'Linear authentication expired.', {
        nextSteps: ['Reconnect Linear from Orca settings.']
      })
    }
    throw toLinearAccessError(error)
  } finally {
    release()
  }
}

async function readIssueWorkspace(
  entry: LinearClientForWorkspace,
  identifier: string,
  signal?: AbortSignal,
  write?: 'reference' | 'record'
): Promise<ResolvedIssue | null> {
  return withLinearRead(
    entry,
    async () => {
      const client = write ? entry.client : getPublicFileUrlClient(entry, signal)
      const query =
        write === 'record' ? ISSUE_BY_UUID_QUERY : write ? ISSUE_WRITE_TARGET_QUERY : ISSUE_QUERY
      const { data } = await client.client.rawRequest<
        RawIssueResponse & LinearIssueByUuidResponse,
        { id: string }
      >(query, { id: identifier })
      const issue = data?.issue
      if (!issue) {
        return null
      }
      return {
        issue: mapIssue(issue),
        workspace: entry.workspace,
        ...(write === 'record' ? { record: mapRawIssueWriteRecord(issue) } : {})
      }
    },
    signal
  )
}

async function readIssueWorkspaces(
  entries: LinearClientForWorkspace[],
  read: (entry: LinearClientForWorkspace) => Promise<ResolvedIssue | null>,
  selection: (string & {}) | 'all',
  initialFailures: WorkspaceReadFailure[],
  requireCompleteMatch: boolean
): Promise<ResolvedIssue[]> {
  if (selection !== 'all') {
    const selected = await read(entries[0])
    return selected ? [selected] : []
  }

  const settled = await Promise.allSettled(entries.map(read))
  const results: ResolvedIssue[] = []
  const failures: LinearAgentAccessError[] = initialFailures.map((failure) => failure.error)

  for (const result of settled) {
    if (result.status === 'fulfilled') {
      if (result.value) {
        results.push(result.value)
      }
      continue
    }
    if (result.reason instanceof LinearAgentAccessError) {
      failures.push(result.reason)
    }
    console.warn('[linear] agent issue read failed:', result.reason)
  }

  if (failures[0] && (results.length === 0 || (requireCompleteMatch && results.length === 1))) {
    throw failures.find(({ code }) => code === 'linear_rate_limited') ?? failures[0]
  }
  return results
}

async function readSearchWorkspace(
  entry: LinearClientForWorkspace,
  query: string,
  limit: number
): Promise<SearchWorkspacePage> {
  const response = await withLinearRead(entry, async () => {
    const raw = await entry.client.client.rawRequest<RawIssueResponse, Record<string, unknown>>(
      SEARCH_QUERY,
      { term: query, first: limit }
    )
    return raw.data?.searchIssues
  })
  return {
    issues: (response?.nodes ?? []).map((issue) => ({
      ...pickSearchIssue(mapIssue(issue)),
      workspace: {
        id: entry.workspace.id,
        name: entry.workspace.organizationName
      }
    })),
    totalCount: typeof response?.totalCount === 'number' ? response.totalCount : undefined,
    hasMore:
      response?.pageInfo?.hasNextPage === true ||
      (response?.totalCount ?? 0) > (response?.nodes?.length ?? 0)
  }
}

async function readSearchWorkspaces(
  entries: LinearClientForWorkspace[],
  query: string,
  limit: number,
  workspaceId?: (string & {}) | 'all',
  initialFailures: WorkspaceReadFailure[] = []
): Promise<{
  results: SearchWorkspacePage[]
  failures: WorkspaceReadFailure[]
  total?: number
}> {
  if (workspaceId && workspaceId !== 'all') {
    const results = [await readSearchWorkspace(entries[0], query, limit)]
    return { results, failures: [], total: sumSearchTotals(results, 1) }
  }

  const settled = await Promise.allSettled(
    entries.map((entry) => readSearchWorkspace(entry, query, limit))
  )
  const attemptedWorkspaceCount = entries.length + initialFailures.length
  const results: SearchWorkspacePage[] = []
  const failures: WorkspaceReadFailure[] = [...initialFailures]
  for (let index = 0; index < settled.length; index += 1) {
    const result = settled[index]
    if (result.status === 'fulfilled') {
      results.push(result.value)
      continue
    }
    if (result.reason instanceof LinearAgentAccessError) {
      failures.push(workspaceFailure(entries[index].workspace, result.reason))
    }
    console.warn('[linear] agent search failed:', result.reason)
  }

  if (results.length === 0 && failures.length === attemptedWorkspaceCount && failures[0]) {
    throw failures[0].error
  }
  return { results, failures, total: sumSearchTotals(results, attemptedWorkspaceCount) }
}
