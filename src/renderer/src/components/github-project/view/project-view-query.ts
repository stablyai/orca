import type { ProjectViewCacheEntry } from '@/store/github/cache/cache-model'
import { WORK_ITEMS_CACHE_TTL } from '@/store/github/cache/cache-policy'
import type { ProjectViewLoadResult } from '@/store/github/github-slice-contract'
import type { GitHubProjectViewError } from '../../../../../shared/github/projects/project-result-types'

export type TabRequest = { queryOverride: string | undefined } & (
  | { status: 'loading' | 'settled' }
  | { status: 'invalidated'; requestId: number }
  | { status: 'unavailable'; error: GitHubProjectViewError }
)

export function settleProjectRequest(
  queryOverride: string | undefined,
  result: ProjectViewLoadResult
): TabRequest {
  if ('invalidated' in result) {
    return { status: 'invalidated', queryOverride, requestId: result.requestId }
  }
  if ('unavailable' in result) {
    return { status: 'unavailable', queryOverride, error: result.unavailable }
  }
  return { status: 'settled', queryOverride }
}

type ProjectQueryState =
  | { status: 'loading' | 'invalidated' | 'ready' | 'missing' }
  | { status: 'failed'; error: GitHubProjectViewError; totalCount?: number }

export function projectQueryState(
  request: TabRequest | undefined,
  cached: ProjectViewCacheEntry<unknown> | undefined
): ProjectQueryState {
  if (request?.status === 'loading') {
    return { status: 'loading' }
  }
  if (
    cached?.fetchedAt === 0 ||
    (request?.status === 'invalidated' && (!cached || cached.requestId <= request.requestId))
  ) {
    return { status: 'invalidated' }
  }
  if (cached) {
    return cached.error
      ? { status: 'failed', error: cached.error, totalCount: cached.totalCount }
      : { status: 'ready' }
  }
  if (request?.status === 'unavailable') {
    return { status: 'failed', error: request.error }
  }
  return { status: 'missing' }
}

export function retryOnReturn(error: GitHubProjectViewError, fetchedAt: number): boolean {
  if (error.type === 'rate_limited') {
    const limit = error.rateLimit
    const retryAt =
      limit?.resetAt !== undefined
        ? limit.resetAt * 1000
        : fetchedAt + (limit ? limit.resetMinutes * 60_000 : WORK_ITEMS_CACHE_TTL)
    return Date.now() >= retryAt
  }
  return error.type === 'network_error' || error.type === 'unknown'
}
