import type { LinearProjectSummary } from '../../../../../shared/linear/project-types'
import { readThroughLinearCache } from './linear-cache-read-through'
import type { LinearFetchOptions, LinearSlice } from './linear-slice-contract'
import { linearListProjects } from '@/runtime/linear/runtime-linear-project-client'
import {
  collectionWithWorkspaceError,
  emptyLinearCollection,
  getSelectedWorkspaceId,
  linearCollectionCacheKey
} from './linear-cache'
import { inflightProjectRequests } from './linear-slice-request-state'
import {
  getLinearReadScope,
  linearReadWriteGuard,
  scopedLinearCacheKey
} from './linear-slice-scope'
import type { AppStoreGet, AppStoreSet } from '../../types'

export function createLinearProjectListActions(
  set: AppStoreSet,
  get: AppStoreGet
): Pick<LinearSlice, 'getCachedLinearProjects' | 'listLinearProjects'> {
  return {
    getCachedLinearProjects: (query, limit = 20, workspaceId, options) => {
      const scope = getLinearReadScope(get().settings, options?.sourceContext)
      const resolvedWorkspaceId = workspaceId ?? getSelectedWorkspaceId(get().linearStatus)
      const cacheKey = linearCollectionCacheKey(
        resolvedWorkspaceId,
        'projects',
        query?.trim(),
        limit
      )
      return get().linearProjectCache[scopedLinearCacheKey(scope, cacheKey)]?.data ?? null
    },

    listLinearProjects: async (query, limit = 20, workspaceId, options?: LinearFetchOptions) => {
      const scope = getLinearReadScope(get().settings, options?.sourceContext)
      const resolvedWorkspaceId = workspaceId ?? getSelectedWorkspaceId(get().linearStatus)
      const trimmed = query?.trim() || undefined
      const cacheKey = scopedLinearCacheKey(
        scope,
        linearCollectionCacheKey(resolvedWorkspaceId, 'projects', trimmed, limit)
      )
      return readThroughLinearCache({
        get,
        action: 'listLinearProjects',
        contextKey: scope.contextKey,
        cacheKey,
        workspaceId: resolvedWorkspaceId,
        force: options?.force,
        empty: emptyLinearCollection(),
        inflight: inflightProjectRequests,
        canWrite: linearReadWriteGuard(scope, get),
        selectCache: (s) => s.linearProjectCache,
        updateCache: (update) => set((s) => ({ linearProjectCache: update(s.linearProjectCache) })),
        fetch: () =>
          linearListProjects(scope.settings, trimmed, limit, resolvedWorkspaceId, {
            force: options?.force
          }),
        onError: (error, cached) =>
          collectionWithWorkspaceError(
            cached?.data ?? emptyLinearCollection<LinearProjectSummary>(),
            resolvedWorkspaceId ?? 'default',
            error
          )
      })
    }
  }
}
