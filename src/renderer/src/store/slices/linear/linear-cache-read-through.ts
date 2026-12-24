import type { AppState } from '../../types'
import type { CacheEntry } from '../../github/cache/cache-model'
import type { LinearWorkspaceSelection } from '../../../../../shared/linear/workspace-types'
import { isIntegrationCredentialDecryptionError } from '../../../../../shared/secure-storage/integration-credential-errors'
import { evictStaleEntries } from '@/store/slices/cache-entry-eviction'
import { isFresh, looksLikeAuthError, shouldRefreshStatusAfterRead } from './linear-cache'
import type { LinearSliceGet } from './linear-slice-contract'
import { getLinearMutationGeneration, type InflightLinearRead } from './linear-slice-request-state'

type LinearCache<T> = Record<string, CacheEntry<T>>

type LinearCacheRead<T> = {
  get: LinearSliceGet
  /** Action name used in the failure warning. */
  action: string
  contextKey: string
  cacheKey: string
  workspaceId: LinearWorkspaceSelection | null | undefined
  force: boolean | undefined
  ttl?: number
  /** Stands in for a fresh entry that holds no data. */
  empty: T
  inflight: Map<string, InflightLinearRead<T>>
  /** Still true when this read may write the store. */
  canWrite: () => boolean
  selectCache: (state: AppState) => LinearCache<T>
  updateCache: (update: (cache: LinearCache<T>) => LinearCache<T>) => void
  fetch: () => Promise<T>
  /** Replaces the default status refresh and `onError` for an auth failure. */
  onAuthError?: () => T
  /** Returns the value to resolve with, or throws to reject the read. */
  onError: (error: unknown, cached: CacheEntry<T> | undefined) => T
}

/** Serves a fresh entry, joins a matching in-flight read, or fetches and publishes the result. */
export function readThroughLinearCache<T>({
  get,
  action,
  contextKey,
  cacheKey,
  workspaceId,
  force,
  ttl,
  empty,
  inflight,
  canWrite,
  selectCache,
  updateCache,
  fetch,
  onAuthError,
  onError
}: LinearCacheRead<T>): T | Promise<T> {
  const cached = selectCache(get())[cacheKey]
  if (!force && isFresh(cached, ttl)) {
    return cached.data ?? empty
  }
  const mutationGeneration = getLinearMutationGeneration()
  const pending = inflight.get(cacheKey)
  if (
    !force &&
    pending?.contextKey === contextKey &&
    pending.mutationGeneration === mutationGeneration
  ) {
    return pending.promise
  }

  const promise = fetch()
    .then((data) => {
      // A newer forced read replaces the entry, so only the latest read publishes.
      if (inflight.get(cacheKey) === entry && canWrite()) {
        updateCache((cache) =>
          evictStaleEntries({ ...cache, [cacheKey]: { data, fetchedAt: Date.now() } })
        )
      }
      return data
    })
    .catch((error: unknown) => {
      console.warn(`[linear] ${action} failed:`, error)
      if (
        (isIntegrationCredentialDecryptionError(error) || looksLikeAuthError(error)) &&
        canWrite()
      ) {
        if (onAuthError) {
          return onAuthError()
        }
        void get().checkLinearConnection(true)
      }
      return onError(error, selectCache(get())[cacheKey])
    })
    .finally(() => {
      if (inflight.get(cacheKey) === entry) {
        inflight.delete(cacheKey)
      }
      if (shouldRefreshStatusAfterRead(workspaceId, get().linearStatus) && canWrite()) {
        void get().checkLinearConnection(true)
      }
    })
  const entry: InflightLinearRead<T> = { promise, contextKey, mutationGeneration }
  inflight.set(cacheKey, entry)
  return promise
}
