import type { LinearSlice } from './linear-slice-contract'
import { clampLinearIssueListLimit } from '#shared/linear/issue-read-limits'
import { linearListProjectIssues } from '@/runtime/linear/runtime-linear-project-client'
import {
  collectionWithWorkspaceError,
  emptyLinearCollection,
  largestCachedCollectionBelowLimit,
  linearCollectionCacheKey
} from './linear-cache'
import { inflightProjectIssueRequests } from './linear-slice-request-state'
import { getLinearReadScope, scopedLinearCacheKey } from './linear-slice-scope'
import { openStoreLinearIssueRead } from './linear-issue-read-actions'
import type { AppStoreGet, AppStoreSet } from '../../types'
import {
  evictStaleEntries,
  MAX_COLLECTION_CACHE_ENTRIES
} from '@/store/slices/cache-entry-eviction'

export function createLinearProjectIssueActions(
  set: AppStoreSet,
  get: AppStoreGet
): Pick<LinearSlice, 'listLinearProjectIssues'> {
  return {
    listLinearProjectIssues: (projectId, workspaceId, limit = 20, options) => {
      const scope = getLinearReadScope(get().settings, options?.sourceContext)
      const effectiveLimit = clampLinearIssueListLimit(limit)
      const key = scopedLinearCacheKey(
        scope,
        linearCollectionCacheKey(workspaceId, 'project-issues', projectId, effectiveLimit)
      )
      return openStoreLinearIssueRead({
        set,
        scope,
        key,
        workspaceId,
        get,
        force: options?.force,
        requests: inflightProjectIssueRequests,
        cached: get().linearProjectIssueCache[key],
        dispatch: (force) =>
          linearListProjectIssues(scope.settings, projectId, effectiveLimit, workspaceId, {
            force: force || options?.force
          }).catch((error: unknown) => {
            console.warn('[linear] listLinearProjectIssues failed:', error)
            const fallback =
              get().linearProjectIssueCache[key]?.data ??
              largestCachedCollectionBelowLimit(
                get().linearProjectIssueCache,
                workspaceId,
                'project-issues',
                projectId,
                effectiveLimit,
                scope.cachePrefix
              ) ??
              emptyLinearCollection()
            return collectionWithWorkspaceError(fallback, workspaceId, error)
          }),
        publish: (data) =>
          set((state) => ({
            linearProjectIssueCache: evictStaleEntries(
              {
                ...state.linearProjectIssueCache,
                [key]: { data, fetchedAt: data.errors?.length ? 0 : Date.now() }
              },
              MAX_COLLECTION_CACHE_ENTRIES
            )
          }))
      })
    }
  }
}
