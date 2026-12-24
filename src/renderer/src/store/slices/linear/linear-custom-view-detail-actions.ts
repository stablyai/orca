import type {
  LinearCustomViewModel,
  LinearCustomViewSummary
} from '../../../../../shared/linear/project-types'
import type { LinearFetchOptions, LinearSlice } from './linear-slice-contract'
import { isIntegrationCredentialDecryptionError } from '../../../../../shared/secure-storage/integration-credential-errors'
import { linearGetCustomView } from '@/runtime/linear/runtime-linear-project-client'
import {
  isFresh,
  linearCollectionCacheKey,
  looksLikeAuthError,
  shouldRefreshStatusAfterRead
} from './linear-cache'
import {
  getLinearCacheGeneration,
  getLinearMutationGeneration,
  inflightCustomViewDetailRequests,
  type InflightLinearDetailRequest
} from './linear-slice-request-state'
import {
  canWriteLinearReadResult,
  getLinearReadScope,
  scopedLinearCacheKey
} from './linear-slice-scope'
import type { AppStoreGet, AppStoreSet } from '../../types'
import { evictStaleEntries } from '@/store/slices/cache-entry-eviction'

export function createLinearCustomViewDetailActions(
  set: AppStoreSet,
  get: AppStoreGet
): Pick<LinearSlice, 'fetchLinearCustomView'> {
  return {
    fetchLinearCustomView: async (
      viewId,
      workspaceId,
      model: LinearCustomViewModel,
      options?: LinearFetchOptions
    ) => {
      const scope = getLinearReadScope(get().settings, options?.sourceContext)
      const { contextKey } = scope
      const cacheKey = scopedLinearCacheKey(
        scope,
        linearCollectionCacheKey(workspaceId, 'custom-view-detail', model, viewId)
      )
      const cached = get().linearCustomViewDetailCache[cacheKey]
      if (!options?.force && isFresh(cached)) {
        return cached.data
      }

      const inflight = inflightCustomViewDetailRequests.get(cacheKey)
      if (
        inflight &&
        inflight.contextKey === contextKey &&
        inflight.mutationGeneration === getLinearMutationGeneration() &&
        !options?.force
      ) {
        return inflight.promise
      }

      let entry: InflightLinearDetailRequest<LinearCustomViewSummary | null>
      const requestCacheGeneration = getLinearCacheGeneration()
      const requestMutationGeneration = getLinearMutationGeneration()
      const promise = linearGetCustomView(scope.settings, viewId, model, workspaceId, {
        force: options?.force
      })
        .then((view) => {
          if (
            inflightCustomViewDetailRequests.get(cacheKey) === entry &&
            canWriteLinearReadResult(
              contextKey,
              requestCacheGeneration,
              requestMutationGeneration,
              get().settings,
              scope.explicitSource
            )
          ) {
            set((s) => ({
              linearCustomViewDetailCache: evictStaleEntries({
                ...s.linearCustomViewDetailCache,
                [cacheKey]: { data: view, fetchedAt: Date.now() }
              })
            }))
          }
          return view
        })
        .catch((error) => {
          console.warn('[linear] fetchLinearCustomView failed:', error)
          if (
            (isIntegrationCredentialDecryptionError(error) || looksLikeAuthError(error)) &&
            canWriteLinearReadResult(
              contextKey,
              requestCacheGeneration,
              requestMutationGeneration,
              get().settings,
              scope.explicitSource
            )
          ) {
            void get().checkLinearConnection(true)
          }
          if (options?.force) {
            throw error
          }
          const cachedResult = get().linearCustomViewDetailCache[cacheKey]
          if (cachedResult) {
            return cachedResult.data
          }
          throw error
        })
        .finally(() => {
          if (inflightCustomViewDetailRequests.get(cacheKey) === entry) {
            inflightCustomViewDetailRequests.delete(cacheKey)
          }
          if (
            shouldRefreshStatusAfterRead(workspaceId, get().linearStatus) &&
            canWriteLinearReadResult(
              contextKey,
              requestCacheGeneration,
              requestMutationGeneration,
              get().settings,
              scope.explicitSource
            )
          ) {
            void get().checkLinearConnection(true)
          }
        })

      entry = {
        promise,
        contextKey,
        mutationGeneration: requestMutationGeneration
      }
      inflightCustomViewDetailRequests.set(cacheKey, entry)
      return promise
    }
  }
}
