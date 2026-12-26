import type { LinearCustomViewModel } from '../../../../../shared/linear/project-types'
import { readThroughLinearCache } from './linear-cache-read-through'
import type { LinearFetchOptions, LinearSlice } from './linear-slice-contract'
import { linearGetCustomView } from '@/runtime/linear/runtime-linear-project-client'
import { linearCollectionCacheKey } from './linear-cache'
import { inflightCustomViewDetailRequests } from './linear-slice-request-state'
import {
  getLinearReadScope,
  linearReadWriteGuard,
  scopedLinearCacheKey
} from './linear-slice-scope'
import type { AppStoreGet, AppStoreSet } from '../../types'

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
      const cacheKey = scopedLinearCacheKey(
        scope,
        linearCollectionCacheKey(workspaceId, 'custom-view-detail', model, viewId)
      )
      return readThroughLinearCache({
        get,
        action: 'fetchLinearCustomView',
        contextKey: scope.contextKey,
        cacheKey,
        workspaceId,
        force: options?.force,
        empty: null,
        inflight: inflightCustomViewDetailRequests,
        canWrite: linearReadWriteGuard(scope, get),
        selectCache: (s) => s.linearCustomViewDetailCache,
        updateCache: (update) =>
          set((s) => ({ linearCustomViewDetailCache: update(s.linearCustomViewDetailCache) })),
        fetch: () =>
          linearGetCustomView(scope.settings, viewId, model, workspaceId, {
            force: options?.force
          }),
        onError: (error, cached) => {
          if (options?.force || !cached) {
            throw error
          }
          return cached.data
        }
      })
    }
  }
}
