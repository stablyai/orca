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
  type PartialWorkItemsResult,
  type WorkItemRestGate
} from './work-item-list-request'
import { listRecentWorkItems, listQueriedWorkItems } from './work-item-pages'
import type { WorkItemListSort } from './work-item-search-query'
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
  localGitOptions: LocalGitExecOptions = {},
  sort?: WorkItemListSort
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
            localGitOptions,
            undefined,
            sort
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
            noCache,
            undefined,
            sort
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

function createSerialGate(): WorkItemRestGate {
  let tail: Promise<void> = Promise.resolve()
  return <T>(task: () => Promise<T>): Promise<T> => {
    const run = tail.then(task)
    tail = run.then(
      () => undefined,
      () => undefined
    )
    return run
  }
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
      // Run queries together so GraphQL searches coalesce into one request while REST fallbacks stay serialized per slot.
      const runRest = createSerialGate()
      const settled = await Promise.allSettled(
        trimmedQueries.map(async (trimmedQuery): Promise<ListWorkItemsBatchEntry<MainWorkItem>> => {
          if (isGitHubWorkItemsQueryTooLarge(trimmedQuery)) {
            return { items: [] }
          }
          const partial = !trimmedQuery
            ? await listRecentWorkItems(
                repoPath,
                issueOwnerRepo,
                prOwnerRepo,
                limit,
                requestedPage,
                connectionId,
                noCache,
                localGitOptions,
                runRest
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
                noCache,
                runRest
              )
          const errors = formatPartialErrors(partial)
          return {
            items: partial.items,
            ...(errors ? { errors } : {})
          }
        })
      )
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
