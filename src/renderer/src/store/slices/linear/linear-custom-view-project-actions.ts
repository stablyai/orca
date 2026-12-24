import type { LinearProjectSummary } from '../../../../../shared/linear/project-types'
import { readThroughLinearCache } from './linear-cache-read-through'
import type { LinearFetchOptions, LinearSlice } from './linear-slice-contract'
import { linearListCustomViewProjects } from '@/runtime/linear/runtime-linear-project-client'
import {
  collectionWithWorkspaceError,
  emptyLinearCollection,
  linearCollectionCacheKey
} from './linear-cache'
import { inflightCustomViewProjectRequests } from './linear-slice-request-state'
import {
  getLinearReadScope,
  linearReadWriteGuard,
  scopedLinearCacheKey
} from './linear-slice-scope'
import type { AppStoreGet, AppStoreSet } from '../../types'

export function createLinearCustomViewProjectActions(
  set: AppStoreSet,
  get: AppStoreGet
): Pick<LinearSlice, 'listLinearCustomViewProjects'> {
  return {
    listLinearCustomViewProjects: async (
      viewId,
      workspaceId,
      limit = 20,
      options?: LinearFetchOptions
    ) => {
      const scope = getLinearReadScope(get().settings, options?.sourceContext)
      const cacheKey = scopedLinearCacheKey(
        scope,
        linearCollectionCacheKey(workspaceId, 'custom-view-projects', viewId, limit)
      )
      return readThroughLinearCache({
        get,
        action: 'listLinearCustomViewProjects',
        contextKey: scope.contextKey,
        cacheKey,
        workspaceId,
        force: options?.force,
        empty: emptyLinearCollection(),
        inflight: inflightCustomViewProjectRequests,
        canWrite: linearReadWriteGuard(scope, get),
        selectCache: (s) => s.linearCustomViewProjectCache,
        updateCache: (update) =>
          set((s) => ({ linearCustomViewProjectCache: update(s.linearCustomViewProjectCache) })),
        fetch: () =>
          linearListCustomViewProjects(scope.settings, viewId, limit, workspaceId, {
            force: options?.force
          }),
        onError: (error, cached) =>
          collectionWithWorkspaceError(
            cached?.data ?? emptyLinearCollection<LinearProjectSummary>(),
            workspaceId,
            error
          )
      })
    }
  }
}
