import { githubTaskBinding } from '@/lib/work-items/github/github-task-observation'
import { knownUnreachableRuntimeHostError } from '@/runtime/hosts/connections/runtime-host-connection-state'
import {
  getWorkItemPageErrorTypes,
  isWorkItemPageIncomplete
} from '../../../../../shared/github/work-items/work-item-page-errors'
import type { AppState, AppStoreGet } from '../../types'
import type {
  GitHubSlice,
  GitHubWorkItemRepoArg,
  GitHubWorkItemsFailedRepo
} from '../github-slice-contract'
import type { ClassifiedError } from '../../../../../shared/errors/classified-error'
import type { GitHubWorkItem } from '../../../../../shared/github/work-items/work-item-types'
import { isGitHubWorkItemsSshRemoteRequiredError } from '../../../../../shared/github/work-items/work-item-ssh-error'
import {
  limitWorkItems,
  sortWorkItemsByRecency
} from '../../../../../shared/work-items/work-item-order'
import {
  getTaskSourceCacheScope,
  type TaskSourceContext
} from '../../../../../shared/work-items/task-source-context'
import { isGitHubWorkItemsQueryTooLarge } from '../../../../../shared/github/work-items/work-items-query-bounds'
import { workItemsCacheKey } from '../cache/cache-identity'
import {
  acquireProviderRequestSlot as acquireWorkItemSlot,
  releaseProviderRequestSlot as releaseWorkItemSlot
} from '../requests/request-coordination'
import {
  classifyWorkItemsFetchFailure,
  getGitHubWorkItemRequestContext,
  findGitHubWorkItemRepo,
  getWorkItemsCacheKeyForOwner,
  isGitHubUnavailableWorkItemsError,
  listGitHubWorkItemsForRepo,
  getGitHubSourceTarget,
  getGitHubWorkItemRowHostId
} from './work-item-routing'

function createFailedWorkItemsRepo(
  repo: GitHubWorkItemRepoArg,
  error: unknown,
  sourceContext: TaskSourceContext | null | undefined
): GitHubWorkItemsFailedRepo {
  const classified = classifyWorkItemsFetchFailure(error)
  return {
    repoId: repo.repoId,
    path: repo.path,
    ...(repo.executionHostId !== undefined ? { executionHostId: repo.executionHostId } : {}),
    ...(sourceContext !== undefined ? { sourceContext } : {}),
    message: classified.message,
    errorType: classified.type
  }
}

// Avoid pinning the full renderer snapshot while queued or waiting for GitHub.
function capturePageRequest(requestState: AppState, r: GitHubWorkItemRepoArg) {
  const repo = findGitHubWorkItemRepo(requestState, r.repoId, r.path, r.sourceContext)
  const requestContext = getGitHubWorkItemRequestContext(
    requestState,
    getGitHubSourceTarget(requestState, repo, r.sourceContext),
    r.repoId,
    r.path,
    r.sourceContext
  )
  const attempt = requestState.githubSourceCollections.capture(repo, r.sourceContext)
  return { requestContext, attempt, requestRepos: requestState.repos }
}

export const createWorkItemAggregateActions = (
  get: AppStoreGet
): Pick<GitHubSlice, 'fetchWorkItemsAcrossRepos' | 'fetchWorkItemsNextPage'> => ({
  fetchWorkItemsAcrossRepos: async (repos, perRepoLimit, displayLimit, query, options) => {
    if (isGitHubWorkItemsQueryTooLarge(query)) {
      return { items: [], failedCount: 0, failedRepos: [], githubUnavailable: false }
    }
    const { fetchWorkItems } = get()
    const failedReposByIndex: (GitHubWorkItemsFailedRepo | undefined)[] = Array.from(
      { length: repos.length },
      () => undefined
    )
    let requestFailureCount = 0
    let unavailableFailureCount = 0
    let skippedSourceCount = 0
    const perProjectResults = await Promise.all(
      repos.map(async (r, index) => {
        const sourceContext = r.sourceContext ?? options?.sourceContext
        try {
          if (r.hostUnreachable) {
            throw knownUnreachableRuntimeHostError('github.listWorkItems')
          }
          return await fetchWorkItems(r.repoId, r.path, perRepoLimit, query, {
            ...options,
            sourceContext
          })
        } catch (err) {
          // Why: fall back to any cache entry (stale or not) before declaring this repo failed; only count as failed when it has nothing to contribute.
          // Why: use perRepoLimit (not displayLimit) so the cache key matches what fetchWorkItems wrote.
          if (isGitHubWorkItemsSshRemoteRequiredError(err)) {
            if (options?.requireComplete) {
              requestFailureCount += 1
              failedReposByIndex[index] = createFailedWorkItemsRepo(r, err, sourceContext)
            }
            skippedSourceCount += 1
            return [] as GitHubWorkItem[]
          }
          requestFailureCount += 1
          if (isGitHubUnavailableWorkItemsError(err)) {
            unavailableFailureCount += 1
          }
          const key =
            sourceContext?.provider === 'github'
              ? workItemsCacheKey(
                  r.repoId,
                  perRepoLimit,
                  query,
                  getTaskSourceCacheScope(sourceContext),
                  (() => {
                    const repo = findGitHubWorkItemRepo(get(), r.repoId, r.path, sourceContext)
                    return repo && githubTaskBinding(repo)
                  })()
                )
              : getWorkItemsCacheKeyForOwner(get(), r.repoId, perRepoLimit, query, r.path)
          const cached = get().workItemsCache[key]?.data
          if (cached && options?.allowStaleFallback !== false) {
            console.warn(`[workItems] ${r.repoId} failed, serving cached:`, err)
            return cached
          }
          console.warn(`[workItems] ${r.repoId} failed:`, err)
          failedReposByIndex[index] = createFailedWorkItemsRepo(r, err, sourceContext)
          return [] as GitHubWorkItem[]
        }
      })
    )
    if (perProjectResults.some((result) => result === undefined)) {
      return undefined
    }
    const failedRepos = failedReposByIndex.filter(
      (entry): entry is GitHubWorkItemsFailedRepo => entry !== undefined
    )
    const failedCount = failedRepos.length
    const merged = limitWorkItems(
      sortWorkItemsByRecency(
        perProjectResults.flatMap((result) => result ?? []),
        (item) => item
      ),
      displayLimit
    )
    // Why: only claim global unavailability when every eligible source failed for a reachability reason; skipped SSH repos aren't GitHub sources here.
    const githubUnavailable =
      requestFailureCount > 0 &&
      requestFailureCount === repos.length - skippedSourceCount &&
      unavailableFailureCount === requestFailureCount
    return {
      items: merged,
      failedCount,
      failedRepos,
      githubUnavailable,
      ...(requestFailureCount > 0 ? { requestFailureCount } : {})
    }
  },

  fetchWorkItemsNextPage: async (repos, perRepoLimit, displayLimit, query, page, options) => {
    if (isGitHubWorkItemsQueryTooLarge(query)) {
      return { items: [], failedCount: 0, errorTypes: [] }
    }
    let failedCount = 0
    const errorTypes: ClassifiedError['type'][] = []
    const perProjectResults = await Promise.all(
      repos.map(async (r) => {
        const { requestContext, attempt, requestRepos } = capturePageRequest(get(), r)
        if (r.hostUnreachable) {
          failedCount += 1
          return [] as GitHubWorkItem[]
        }
        await acquireWorkItemSlot()
        try {
          if (!get().githubSourceCollections.current(attempt)) {
            return undefined
          }
          const envelope = await listGitHubWorkItemsForRepo(requestContext, {
            limit: perRepoLimit,
            query: query || undefined,
            page,
            ...(options?.skipExhausted ? { skipExhausted: true } : {}),
            ...(options?.noCache ? { noCache: true } : {}),
            ...(options?.wakeWslDistro ? { wakeWslDistro: true } : {})
          })
          if (!get().githubSourceCollections.accept(attempt, envelope, query, false)) {
            return undefined
          }
          errorTypes.push(...getWorkItemPageErrorTypes(envelope.errors))
          // Page-N errors bypass initial-fetch banners; log them to expose silent truncation.
          if (envelope.errors?.issues) {
            console.warn(
              `[workItems] next page ${r.repoId} issues-side partial failure:`,
              envelope.errors.issues
            )
          }
          if (envelope.errors?.prs) {
            console.warn(
              `[workItems] next page ${r.repoId} prs-side partial failure:`,
              envelope.errors.prs
            )
          }
          if (options?.requireComplete && isWorkItemPageIncomplete(envelope.errors)) {
            failedCount += 1
            return [] as GitHubWorkItem[]
          }
          const repoHostId = getGitHubWorkItemRowHostId(
            { repos: requestRepos },
            r.repoId,
            r.path,
            r.sourceContext
          )
          const items = envelope.items.map((item): GitHubWorkItem => ({
            ...item,
            repoId: r.repoId,
            ...(repoHostId ? { repoHostId } : {})
          }))
          return get().githubTaskCache.acceptSearch(items, attempt.binding)
        } catch (err) {
          if (!get().githubSourceCollections.current(attempt)) {
            return undefined
          }
          if (isGitHubWorkItemsSshRemoteRequiredError(err)) {
            if (options?.requireComplete) {
              failedCount += 1
            }
            return [] as GitHubWorkItem[]
          }
          console.warn(`[workItems] next page ${r.repoId} failed:`, err)
          failedCount += 1
          return [] as GitHubWorkItem[]
        } finally {
          releaseWorkItemSlot()
        }
      })
    )
    if (perProjectResults.some((result) => result === undefined)) {
      return undefined
    }
    const merged = sortWorkItemsByRecency(
      perProjectResults.flatMap((result) => result ?? []),
      (item) => item
    ).slice(0, displayLimit)
    return { items: merged, failedCount, errorTypes }
  }
})
