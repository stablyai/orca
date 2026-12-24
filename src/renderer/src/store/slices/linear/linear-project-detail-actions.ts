import { readThroughLinearCache } from './linear-cache-read-through'
import type { LinearFetchOptions, LinearSlice } from './linear-slice-contract'
import { linearGetProject } from '@/runtime/linear/runtime-linear-project-client'
import { linearCollectionCacheKey } from './linear-cache'
import { inflightProjectDetailRequests } from './linear-slice-request-state'
import {
  getLinearReadScope,
  linearReadWriteGuard,
  scopedLinearCacheKey
} from './linear-slice-scope'
import type { AppStoreGet, AppStoreSet } from '../../types'

export function createLinearProjectDetailActions(
  set: AppStoreSet,
  get: AppStoreGet
): Pick<LinearSlice, 'fetchLinearProject'> {
  return {
    fetchLinearProject: async (id, workspaceId, options?: LinearFetchOptions) => {
      const scope = getLinearReadScope(get().settings, options?.sourceContext)
      const cacheKey = scopedLinearCacheKey(
        scope,
        linearCollectionCacheKey(workspaceId, 'project-detail', id)
      )
      return readThroughLinearCache({
        get,
        action: 'fetchLinearProject',
        contextKey: scope.contextKey,
        cacheKey,
        workspaceId,
        force: options?.force,
        empty: null,
        inflight: inflightProjectDetailRequests,
        canWrite: linearReadWriteGuard(scope, get),
        selectCache: (s) => s.linearProjectDetailCache,
        updateCache: (update) =>
          set((s) => ({ linearProjectDetailCache: update(s.linearProjectDetailCache) })),
        fetch: () =>
          linearGetProject(scope.settings, id, workspaceId, {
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
