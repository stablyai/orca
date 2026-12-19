import { githubTaskBinding } from '@/lib/work-items/github/github-task-observation'
import type { StateCreator } from 'zustand'
import type { AppState } from '../../types'
import type { GitHubSlice } from '../github-slice-contract'
import { getWorkItemCountedTotalPages } from '../../../../../shared/work-items/work-item-pagination'
import { getTaskSourceCacheScope } from '../../../../../shared/work-items/task-source-context'
import { isGitHubWorkItemsQueryTooLarge } from '../../../../../shared/github/work-items/work-items-query-bounds'
import { workItemsCacheKey } from '../cache/cache-identity'
import {
  acquireProviderRequestSlot as acquireWorkItemSlot,
  inflightWorkItemsRequests,
  releaseProviderRequestSlot as releaseWorkItemSlot,
  waitForWorkItems
} from '../requests/request-coordination'
import {
  countGitHubWorkItemsForRepo,
  getGitHubWorkItemRequestContext,
  findGitHubWorkItemRepo,
  getGitHubWorkItemSourceCacheScope,
  getGitHubSourceTarget,
  getWorkItemsInflightKey
} from './work-item-routing'

export const createWorkItemCountActions = (
  get: Parameters<StateCreator<AppState>>[1]
): Pick<GitHubSlice, 'countWorkItemsAcrossRepos'> => ({
  countWorkItemsAcrossRepos: async (repos, query, perRepoLimit, options) => {
    if (isGitHubWorkItemsQueryTooLarge(query)) {
      return { totalCount: 0, totalPages: 0 }
    }
    const owner = get().githubSourceCollections
    const attempts = repos.map((r) =>
      owner.capture(
        findGitHubWorkItemRepo(get(), r.repoId, r.path, r.sourceContext),
        r.sourceContext
      )
    )
    const key = owner.countKey(
      attempts.map((attempt) => attempt.scope),
      query,
      perRepoLimit
    )
    const counts = await Promise.all(
      repos.map(async (r, index) => {
        if (r.hostUnreachable) {
          return undefined
        }
        const requestState = get(),
          attempt = attempts[index]
        const requestContext = getGitHubWorkItemRequestContext(
          requestState,
          getGitHubSourceTarget(requestState, attempt.repo, r.sourceContext),
          r.repoId,
          r.path,
          r.sourceContext
        )
        const cacheKey = workItemsCacheKey(
          r.repoId,
          perRepoLimit,
          query,
          r.sourceContext
            ? getTaskSourceCacheScope(r.sourceContext)
            : attempt.repo
              ? getGitHubWorkItemSourceCacheScope(attempt.repo)
              : undefined,
          attempt.repo && githubTaskBinding(attempt.repo)
        )
        const inflightKey = getWorkItemsInflightKey(
          requestState,
          cacheKey,
          requestContext.target,
          attempt
        )
        const discovery = () => inflightWorkItemsRequests.get(inflightKey)
        // The matching list page carries this count; waiting for it turns the count read into a cache hit.
        // A forced read queued behind a weaker one registers only once that one settles, so look twice:
        // first through fetchWorkItems' waiters so it registers before the second look, then passively
        // so the count cannot keep a read alive that only a cancelled caller wanted.
        for (let waits = 0, list = discovery(); list && waits < 2; waits++, list = discovery()) {
          await (waits ? list.promise : waitForWorkItems(list, undefined)).catch(() => undefined)
        }
        let count: number
        await acquireWorkItemSlot()
        try {
          if (!owner.current(attempt)) {
            return undefined
          }
          count = await countGitHubWorkItemsForRepo(requestContext, {
            query: query || undefined,
            ...(options?.wakeWslDistro ? { wakeWslDistro: true } : {})
          })
        } catch {
          return undefined
        } finally {
          releaseWorkItemSlot()
        }
        await discovery()?.promise.catch(() => undefined)
        const evidence = owner.verified(attempt, query)
        if (!owner.current(attempt) || (attempt.binding && !evidence)) {
          return undefined
        }
        if (evidence?.empty && count !== 0) {
          return undefined
        }
        if (Number.isFinite(count) && (count > 0 || !attempt.binding)) {
          return count
        }
        return evidence?.empty ? 0 : undefined
      })
    )
    if (
      counts.some((count) => count === undefined) ||
      attempts.some((attempt) => !owner.current(attempt))
    ) {
      return undefined
    }
    const valid = counts.flatMap((count) => (count === undefined ? [] : [count]))
    const answer = {
      totalCount: valid.reduce((sum, count) => sum + count, 0),
      totalPages: getWorkItemCountedTotalPages(valid, perRepoLimit)
    }
    return attempts.every((attempt) => attempt.binding)
      ? owner.answer(key, attempts, answer, query, perRepoLimit)
      : answer
  }
})
