import {
  withGitHubRepoExecution,
  type LocalGitExecOptions
} from '../../repositories/github-repository-identity'
import type {
  ListWorkItemsBatchEntry,
  ListWorkItemsBatchResult,
  ListWorkItemsResult
} from '../../../../shared/github/work-items/work-item-types'
import type { IssueSourcePreference } from '../../../../shared/repository/repo-types'
import { isGitHubWorkItemsQueryTooLarge } from '../../../../shared/github/work-items/work-items-query-bounds'
import { parseTaskQuery } from '../../../../shared/work-items/task-query'
import { acquire, release } from '../../execution/github-operation-slots'

import { resolveIssueGitHubApiRepositorySource } from '../../repositories/github-api-repository'
import type { MainWorkItem } from './../map/work-item-field-coercion'
import {
  normalizeWorkItemPage,
  resolvePrWorkItemSource,
  type PartialWorkItemsResult
} from './work-item-list-request'
import { listRecentWorkItems, listQueriedWorkItems } from './work-item-pages'
import { isTaskRepositoryIneligible } from '../../../git/remotes/task-repository-eligibility'

function formatPartialErrors(
  partial: Pick<PartialWorkItemsResult, 'issuesError' | 'prsError'>
): ListWorkItemsResult<MainWorkItem>['errors'] {
  if (!partial.issuesError && !partial.prsError) {
    return undefined
  }
  return {
    ...(partial.issuesError ? { issues: partial.issuesError } : {}),
    ...(partial.prsError ? { prs: partial.prsError } : {})
  }
}

export async function listWorkItems(
  repoPath: string,
  limit = 24,
  query?: string,
  page?: number,
  preference?: IssueSourcePreference,
  connectionId?: string | null,
  noCache?: boolean,
  localGitOptions: LocalGitExecOptions = {}
): Promise<ListWorkItemsResult<MainWorkItem>> {
  return withGitHubRepoExecution(repoPath, connectionId, localGitOptions, async () => {
    const trimmedQuery = query?.trim() ?? ''
    const requestedPage = normalizeWorkItemPage(page)
    if (isGitHubWorkItemsQueryTooLarge(trimmedQuery)) {
      return {
        items: [],
        sources: {
          issues: null,
          prs: null,
          originCandidate: null,
          upstreamCandidate: null
        }
      }
    }
    const [issueResolved, prResolved] = await Promise.all([
      resolveIssueGitHubApiRepositorySource(repoPath, preference, connectionId, localGitOptions),
      resolvePrWorkItemSource(repoPath, preference, connectionId, localGitOptions)
    ])
    const issueOwnerRepo = issueResolved.source
    const prOwnerRepo = prResolved.source
    const ineligible =
      !issueOwnerRepo &&
      !prOwnerRepo &&
      (await isTaskRepositoryIneligible(repoPath, 'github', connectionId, localGitOptions))
    await acquire()
    try {
      // Preserve fetch failures for IPC; an empty fallback would hide per-repo outages.
      const partial = !trimmedQuery
        ? await listRecentWorkItems(
            repoPath,
            issueOwnerRepo,
            prOwnerRepo,
            limit,
            requestedPage,
            connectionId,
            noCache,
            localGitOptions
          )
        : await listQueriedWorkItems(
            repoPath,
            issueOwnerRepo,
            prOwnerRepo,
            parseTaskQuery(trimmedQuery),
            limit,
            requestedPage,
            connectionId,
            localGitOptions,
            noCache
          )

      const errors = formatPartialErrors(partial)
      return {
        items: partial.items,
        sources: {
          issues: issueOwnerRepo,
          prs: prOwnerRepo,
          originCandidate: prResolved.originCandidate,
          upstreamCandidate: prResolved.upstreamCandidate,
          ...(ineligible ? { ineligible: true as const } : {})
        },
        ...(errors ? { errors } : {}),
        ...(issueResolved.fellBack ? { issueSourceFellBack: true } : {})
      }
    } finally {
      release()
    }
  })
}

export async function listWorkItemQueries(
  repoPath: string,
  queries: readonly string[],
  limit = 24,
  page?: number,
  preference?: IssueSourcePreference,
  connectionId?: string | null,
  noCache?: boolean,
  localGitOptions: LocalGitExecOptions = {}
): Promise<ListWorkItemsBatchResult<MainWorkItem>> {
  return withGitHubRepoExecution(repoPath, connectionId, localGitOptions, async () => {
    const requestedPage = normalizeWorkItemPage(page)
    const trimmedQueries = queries.map((query) => query.trim())
    if (trimmedQueries.every((query) => isGitHubWorkItemsQueryTooLarge(query))) {
      return {
        results: trimmedQueries.map(() => ({ items: [] })),
        sources: {
          issues: null,
          prs: null,
          originCandidate: null,
          upstreamCandidate: null
        }
      }
    }
    const [issueResolved, prResolved] = await Promise.all([
      resolveIssueGitHubApiRepositorySource(repoPath, preference, connectionId, localGitOptions),
      resolvePrWorkItemSource(repoPath, preference, connectionId, localGitOptions)
    ])
    const issueOwnerRepo = issueResolved.source
    const prOwnerRepo = prResolved.source
    const ineligible =
      !issueOwnerRepo &&
      !prOwnerRepo &&
      (await isTaskRepositoryIneligible(repoPath, 'github', connectionId, localGitOptions))
    await acquire()
    try {
      // Run queries sequentially inside one slot so desktop gh concurrency stays bounded per slot.
      const settled: PromiseSettledResult<ListWorkItemsBatchEntry<MainWorkItem>>[] = []
      for (const trimmedQuery of trimmedQueries) {
        if (isGitHubWorkItemsQueryTooLarge(trimmedQuery)) {
          settled.push({ status: 'fulfilled', value: { items: [] } })
          continue
        }
        try {
          const partial = !trimmedQuery
            ? await listRecentWorkItems(
                repoPath,
                issueOwnerRepo,
                prOwnerRepo,
                limit,
                requestedPage,
                connectionId,
                noCache,
                localGitOptions
              )
            : await listQueriedWorkItems(
                repoPath,
                issueOwnerRepo,
                prOwnerRepo,
                parseTaskQuery(trimmedQuery),
                limit,
                requestedPage,
                connectionId,
                localGitOptions,
                noCache
              )
          const errors = formatPartialErrors(partial)
          settled.push({
            status: 'fulfilled',
            value: {
              items: partial.items,
              ...(errors ? { errors } : {})
            }
          })
        } catch (reason) {
          settled.push({ status: 'rejected', reason })
        }
      }
      const firstRejection = settled.find((entry) => entry.status === 'rejected')
      if (firstRejection && settled.every((entry) => entry.status === 'rejected')) {
        throw firstRejection.reason
      }
      const results: ListWorkItemsBatchEntry<MainWorkItem>[] = settled.map((entry) => {
        if (entry.status === 'fulfilled') {
          return entry.value
        }
        const message = entry.reason instanceof Error ? entry.reason.message : String(entry.reason)
        return {
          items: [],
          error: message || 'Failed to load GitHub work items'
        }
      })
      return {
        results,
        sources: {
          issues: issueOwnerRepo,
          prs: prOwnerRepo,
          originCandidate: prResolved.originCandidate,
          upstreamCandidate: prResolved.upstreamCandidate,
          ...(ineligible ? { ineligible: true as const } : {})
        },
        ...(issueResolved.fellBack ? { issueSourceFellBack: true } : {})
      }
    } finally {
      release()
    }
  })
}
