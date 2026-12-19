import { githubTaskBinding } from '@/lib/work-items/github/github-task-observation'
import { getTaskPageRepoSourceContext } from '@/lib/work-items/task-repo-source-context'
import type { StateCreator } from 'zustand'
import type { AppState } from '../../types'
import type { GitHubSlice } from '../github-slice-contract'
import type { GitHubWorkItem } from '../../../../../shared/github/work-items/work-item-types'
import type { WorkItemsCacheError } from '../cache/cache-model'
import { isGitHubWorkItemsSshRemoteRequiredError } from '../../../../../shared/github/work-items/work-item-ssh-error'
import { getTaskSourceCacheScope } from '../../../../../shared/work-items/task-source-context'
import { getRepoExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { findRepoForGitHubOwner } from '../repositories/repository-routing'
import { isGitHubWorkItemsQueryTooLarge } from '../../../../../shared/github/work-items/work-items-query-bounds'
import { reconcileCatalogRows } from '../../../../../shared/collections/catalog-row-reconcile'
import { structuralValuesEqual } from '../../../../../shared/collections/structural-value-equality'
import { workItemsCacheKey } from '../cache/cache-identity'
import { sharedPromiseSettlementWaiters } from '../../../../../shared/concurrency/promise-settlement-waiters'
import { isFresh, withBoundedCacheEntry, WORK_ITEMS_CACHE_TTL } from '../cache/cache-policy'
import {
  acquireProviderRequestSlot as acquireWorkItemSlot,
  inflightWorkItemsRequests,
  type InflightWorkItems,
  waitForWorkItems,
  nextProviderRequestId,
  ownsInflightRequest,
  releaseProviderRequestSlot as releaseWorkItemSlot
} from '../requests/request-coordination'
import {
  getGitHubWorkItemRequestContext,
  findGitHubWorkItemRepo,
  getGitHubWorkItemSourceCacheScope,
  getGitHubWorkItemRowHostId,
  getGitHubWorkItemSourceHostId,
  getWorkItemsCacheKeyForOwner,
  getWorkItemsInflightKey,
  listGitHubWorkItemsForRepo,
  getGitHubSourceTarget
} from './work-item-routing'

export const createWorkItemFetchActions = (
  set: Parameters<StateCreator<AppState>>[0],
  get: Parameters<StateCreator<AppState>>[1]
): Pick<
  GitHubSlice,
  | 'getCachedWorkItems'
  | 'getWorkItemsSourcesAndError'
  | 'getWorkItemsAnySourcesForRepo'
  | 'fetchWorkItems'
> => ({
  getCachedWorkItems: (repoId, limit, query, repoPath, sourceContext) => {
    if (isGitHubWorkItemsQueryTooLarge(query)) {
      return null
    }
    const state = get()
    const key =
      sourceContext?.provider === 'github'
        ? workItemsCacheKey(
            repoId,
            limit,
            query,
            getTaskSourceCacheScope(sourceContext),
            (() => {
              const repo = findGitHubWorkItemRepo(state, repoId, repoPath ?? '', sourceContext)
              return repo && githubTaskBinding(repo)
            })()
          )
        : getWorkItemsCacheKeyForOwner(state, repoId, limit, query, repoPath)
    return get().workItemsCache[key]?.data ?? null
  },

  getWorkItemsSourcesAndError: (repoId, limit, query, repoPath) => {
    if (isGitHubWorkItemsQueryTooLarge(query)) {
      return { sources: null, error: null }
    }
    const key = getWorkItemsCacheKeyForOwner(get(), repoId, limit, query, repoPath)
    const entry = get().workItemsCache[key]
    return {
      sources: entry?.sources ?? null,
      error: entry?.error ?? null
    }
  },

  getWorkItemsAnySourcesForRepo: (repoId, limit, repoPath) => {
    const state = get()
    const cache = state.workItemsCache
    const repo = findRepoForGitHubOwner(state, repoId, repoPath ?? '')
    const binding = repo && githubTaskBinding(repo)
    const hostScope = repo ? getRepoExecutionHostId(repo) : undefined
    const primary = cache[workItemsCacheKey(repoId, limit, '', hostScope, binding)]?.sources
    if (primary) {
      return primary
    }
    // Why: only scopes this repo row's own reads write; a pinned task source may read another repo under the same binding.
    // Resolved on the first same-binding entry outside the host bucket, since most cache entries fail the cheap checks.
    let taskPageScope: string | null | undefined
    for (const [key, entry] of Object.entries(cache)) {
      const read = entry.collection
      if (!entry.sources || !read || entry.sourceBinding !== binding) {
        continue
      }
      if (read.cacheScope !== hostScope) {
        if (taskPageScope === undefined) {
          const taskPageSource = getTaskPageRepoSourceContext(repo, 'github')
          taskPageScope = taskPageSource ? getTaskSourceCacheScope(taskPageSource) : null
        }
        if (read.cacheScope !== taskPageScope) {
          continue
        }
      }
      if (key === workItemsCacheKey(repoId, read.limit, read.query, read.cacheScope, binding)) {
        return entry.sources
      }
    }
    return null
  },

  fetchWorkItems: async (
    repoId,
    repoPath,
    limit,
    query,
    options
  ): Promise<readonly GitHubWorkItem[] | undefined> => {
    if (isGitHubWorkItemsQueryTooLarge(query)) {
      return []
    }
    const requestState = get()
    const repo = findGitHubWorkItemRepo(requestState, repoId, repoPath, options?.sourceContext)
    const ownerHostId = getGitHubWorkItemSourceHostId(repo, options?.sourceContext)
    const cacheScope = getGitHubWorkItemSourceCacheScope(repo, options?.sourceContext)
    const key = workItemsCacheKey(repoId, limit, query, cacheScope, repo && githubTaskBinding(repo))
    const attempt = requestState.githubSourceCollections.capture(repo, options?.sourceContext)
    const binding = attempt.binding
    if (!requestState.githubSourceCollections.current(attempt)) {
      return undefined
    }
    const cached = get().workItemsCache[key]
    if (!options?.force && isFresh(cached, WORK_ITEMS_CACHE_TTL)) {
      return cached.data ?? []
    }

    const requestContext = getGitHubWorkItemRequestContext(
      requestState,
      getGitHubSourceTarget(requestState, repo, options?.sourceContext),
      repoId,
      repoPath,
      options?.sourceContext
    )
    const inflightKey = getWorkItemsInflightKey(requestState, key, requestContext.target, attempt)
    let waitedForUpgrade = false
    for (;;) {
      const existing = inflightWorkItemsRequests.get(inflightKey)
      if (!existing || existing.controller.signal.aborted) {
        break
      }
      // Why: a forcing/noCache caller must not dedupe to a weaker in-flight fetch (noCache is stricter — it must bypass gh api's cache too).
      const weakerThanRequested =
        (options?.force && !existing.force) ||
        (options?.noCache && !existing.noCache) ||
        (options?.requireComplete && !existing.requireComplete) ||
        (options?.wakeWslDistro && !existing.wakeWslDistro)
      if (!weakerThanRequested) {
        return waitForWorkItems(existing, options?.signal)
      }
      // Wait once for weaker requests to coalesce upgrades without starvation.
      if (waitedForUpgrade) {
        break
      }
      waitedForUpgrade = true
      await waitForWorkItems(existing, options?.signal).catch(() => {})
      if (options?.signal?.aborted) {
        return undefined
      }
    }

    const requestId = nextProviderRequestId()
    const controller = new AbortController()
    const request = (async () => {
      await acquireWorkItemSlot()
      try {
        if (controller.signal.aborted || !get().githubSourceCollections.current(attempt)) {
          return undefined
        }
        const envelope = await listGitHubWorkItemsForRepo(
          requestContext,
          {
            limit,
            query: query || undefined,
            ...(options?.noCache ? { noCache: true } : {}),
            ...(options?.wakeWslDistro ? { wakeWslDistro: true } : {})
          },
          // Only a cancellable caller moves the call onto the abortable transport.
          options?.signal ? controller.signal : undefined
        )
        const currentRepo = findGitHubWorkItemRepo(get(), repoId, repoPath, options?.sourceContext)
        const currentHostId = getGitHubWorkItemSourceHostId(currentRepo, options?.sourceContext)
        // Why: repo ownership changed, so this response belongs to an older execution-host bucket (host focus changes alone are fine).
        if ((currentHostId ?? null) !== (ownerHostId ?? null)) {
          return undefined
        }
        // Only current key owner writes: force-only still permits gh cache, so late weaker results would bury fresher rows under new fetchedAt for a full TTL.
        if (!ownsInflightRequest(inflightWorkItemsRequests, inflightKey, requestId)) {
          return undefined
        }
        if (!get().githubSourceCollections.accept(attempt, envelope, query, true)) {
          return undefined
        }
        // Why: stamp repoId at the fetch boundary so downstream consumers can rely on it — main doesn't know Orca's Repo.id.
        const repoHostId = getGitHubWorkItemRowHostId(
          requestState,
          repoId,
          repoPath,
          options?.sourceContext
        )
        // Older search rows can't undo an accepted task record; newer ones still show.
        const items: GitHubWorkItem[] = [
          ...get().githubTaskCache.acceptSearch(
            envelope.items.map((item) => ({
              ...item,
              repoId,
              ...(repoHostId ? { repoHostId } : {})
            })),
            binding
          )
        ]
        if (options?.requireComplete && (envelope.errors?.issues || envelope.errors?.prs)) {
          throw new Error('GitHub work-item fetch returned a partial result.')
        }
        // Why: only surface issues-side errors here; PR-side failures predate the issue-source split (#1076) and are out of scope for this banner (design doc §2).
        const issuesError = envelope.errors?.issues
        // Why: errors.issues without sources.issues has no slug for the banner, so it's dropped from the cache; log it so this rare case is visible in devtools.
        if (issuesError && !envelope.sources.issues) {
          console.warn(
            '[workItems] dropping issues-side error with no resolved source:',
            issuesError
          )
        }
        const errorForCache: WorkItemsCacheError | undefined =
          issuesError && envelope.sources.issues
            ? { ...issuesError, source: envelope.sources.issues }
            : undefined
        // TaskPage shallow-selects entries; fresh wrappers remap rows even on no-op. IPC clones nested records, so reconcile structurally and preserve unchanged refs, mutating only fetchedAt for equal data.
        set((s) => {
          const previousEntry = s.workItemsCache[key]
          const previousData = previousEntry?.data ?? []
          const reconciled = reconcileCatalogRows(
            previousData,
            items,
            (row) => `${row.repoId}\0${row.id}`
          )
          const nextFellBack = envelope.issueSourceFellBack ? true : undefined
          const sourcesUnchanged = structuralValuesEqual(previousEntry?.sources, envelope.sources)
          const errorUnchanged = structuralValuesEqual(previousEntry?.error, errorForCache)
          const fellBackUnchanged = previousEntry?.issueSourceFellBack === nextFellBack
          if (
            previousEntry &&
            reconciled === previousData &&
            sourcesUnchanged &&
            errorUnchanged &&
            fellBackUnchanged
          ) {
            previousEntry.fetchedAt = Date.now()
            return s
          }
          const previousSources = previousEntry?.sources
          const previousError = previousEntry?.error
          return {
            workItemsCache: withBoundedCacheEntry(s.workItemsCache, key, {
              // reconcileCatalogRows returns previous array on structural match.
              data: reconciled,
              sourceBinding: repo && githubTaskBinding(repo),
              collection: { owner: attempt.owner?.id ?? 0, limit, query, cacheScope },
              fetchedAt: Date.now(),
              sources:
                sourcesUnchanged && previousSources !== undefined
                  ? previousSources
                  : envelope.sources,
              ...(errorForCache
                ? {
                    error:
                      errorUnchanged && previousError !== undefined ? previousError : errorForCache
                  }
                : {}),
              ...(nextFellBack ? { issueSourceFellBack: true } : {})
            })
          }
        })
        return items
      } catch (err) {
        if (controller.signal.aborted || !get().githubSourceCollections.current(attempt)) {
          return undefined
        }
        // Why: rethrow but keep the stale cache entry so the UI still renders while the user retries.
        if (!isGitHubWorkItemsSshRemoteRequiredError(err)) {
          console.error('Failed to fetch GitHub work items:', err)
        }
        throw err
      } finally {
        releaseWorkItemSlot()
      }
    })().finally(() => {
      if (ownsInflightRequest(inflightWorkItemsRequests, inflightKey, requestId)) {
        inflightWorkItemsRequests.delete(inflightKey)
      }
    })

    const inflight: InflightWorkItems = {
      promise: request,
      controller,
      waiters: sharedPromiseSettlementWaiters<readonly GitHubWorkItem[] | undefined>(request),
      requestId,
      force: Boolean(options?.force),
      noCache: Boolean(options?.noCache),
      requireComplete: Boolean(options?.requireComplete),
      wakeWslDistro: Boolean(options?.wakeWslDistro)
    }
    inflightWorkItemsRequests.set(inflightKey, inflight)
    return waitForWorkItems(inflight, options?.signal)
  }
})
