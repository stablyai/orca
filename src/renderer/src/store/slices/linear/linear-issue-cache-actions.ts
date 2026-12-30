import { clampLinearIssueListLimit } from '../../../../../shared/linear/issue-read-limits'
import type { LinearIssueReadArgs, LinearSlice, LinearFetchOptions } from './linear-slice-contract'
import { getSelectedWorkspaceId, linearListCacheKey, linearSearchCacheKey } from './linear-cache'
import { consumeLinearIssueRead } from './linear-issue-read-lifecycle'
import {
  getLinearReadScope,
  normalizeListAttributeFilter,
  scopedLinearCacheKey
} from './linear-slice-scope'
import type { AppStoreGet, AppStoreSet } from '../../types'

export function createLinearIssueCacheActions(
  _set: AppStoreSet,
  get: AppStoreGet
): Pick<LinearSlice, 'getCachedLinearIssues' | 'prefetchLinearIssues'> {
  return {
    getCachedLinearIssues: (args: LinearIssueReadArgs, options) => {
      const scope = getLinearReadScope(get().settings, options?.sourceContext)
      const workspaceId = getSelectedWorkspaceId(get().linearStatus, options)
      if (args.kind === 'search') {
        const cacheKey = scopedLinearCacheKey(
          scope,
          linearSearchCacheKey(workspaceId, args.query, args.limit ?? 20, args.teamIds)
        )
        return get().linearSearchCache[cacheKey]?.data ?? null
      }
      const limit = clampLinearIssueListLimit(args.limit)
      const attributeFilter = normalizeListAttributeFilter(args.attributeFilter)
      const cacheKey = scopedLinearCacheKey(
        scope,
        linearListCacheKey(
          workspaceId,
          args.filter ?? 'assigned',
          limit,
          attributeFilter,
          args.teamIds
        )
      )
      return get().linearListCache[cacheKey]?.data ?? null
    },

    prefetchLinearIssues: (args: LinearIssueReadArgs, options?: LinearFetchOptions) => {
      const complete =
        args.kind === 'search'
          ? consumeLinearIssueRead(
              get().searchLinearIssues(args.query, args.limit, {
                ...options,
                teamIds: args.teamIds
              })
            )
          : consumeLinearIssueRead(get().listLinearIssues(args, options))
      void complete.catch(() => {})
    }
  }
}
