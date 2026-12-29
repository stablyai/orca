import type {
  LinearCustomViewModel,
  LinearCustomViewSummary
} from '../../../../../shared/linear/project-types'
import { readThroughLinearCache } from './linear-cache-read-through'
import type { LinearFetchOptions, LinearSlice } from './linear-slice-contract'
import { linearListCustomViews } from '@/runtime/linear/runtime-linear-project-client'
import {
  collectionWithWorkspaceError,
  emptyLinearCollection,
  getSelectedWorkspaceId,
  linearCollectionCacheKey
} from './linear-cache'
import { inflightCustomViewRequests } from './linear-slice-request-state'
import {
  getLinearReadScope,
  linearReadWriteGuard,
  scopedLinearCacheKey
} from './linear-slice-scope'
import type { AppStoreGet, AppStoreSet } from '../../types'

export function createLinearCustomViewListActions(
  set: AppStoreSet,
  get: AppStoreGet
): Pick<LinearSlice, 'getCachedLinearCustomViews' | 'listLinearCustomViews'> {
  return {
    getCachedLinearCustomViews: (model, limit = 20, workspaceId, options) => {
      const scope = getLinearReadScope(get().settings, options?.sourceContext)
      const resolvedWorkspaceId = workspaceId ?? getSelectedWorkspaceId(get().linearStatus)
      const cacheKey = linearCollectionCacheKey(resolvedWorkspaceId, 'custom-views', model, limit)
      return get().linearCustomViewCache[scopedLinearCacheKey(scope, cacheKey)]?.data ?? null
    },

    listLinearCustomViews: async (
      model: LinearCustomViewModel,
      limit = 20,
      workspaceId,
      options?: LinearFetchOptions
    ) => {
      const scope = getLinearReadScope(get().settings, options?.sourceContext)
      const resolvedWorkspaceId = workspaceId ?? getSelectedWorkspaceId(get().linearStatus)
      const cacheKey = scopedLinearCacheKey(
        scope,
        linearCollectionCacheKey(resolvedWorkspaceId, 'custom-views', model, limit)
      )
      return readThroughLinearCache({
        get,
        action: 'listLinearCustomViews',
        contextKey: scope.contextKey,
        cacheKey,
        workspaceId: resolvedWorkspaceId,
        force: options?.force,
        empty: emptyLinearCollection(),
        inflight: inflightCustomViewRequests,
        canWrite: linearReadWriteGuard(scope, get),
        selectCache: (s) => s.linearCustomViewCache,
        updateCache: (update) =>
          set((s) => ({ linearCustomViewCache: update(s.linearCustomViewCache) })),
        fetch: () =>
          linearListCustomViews(scope.settings, model, limit, resolvedWorkspaceId, {
            force: options?.force
          }),
        onError: (error, cached) =>
          collectionWithWorkspaceError(
            cached?.data ?? emptyLinearCollection<LinearCustomViewSummary>(),
            resolvedWorkspaceId ?? 'default',
            error
          )
      })
    }
  }
}
