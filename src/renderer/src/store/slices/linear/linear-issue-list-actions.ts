import type { LinearIssue } from '../../../../../shared/linear/issue-types'
import type { LinearCollectionResult } from '../../../../../shared/linear/workspace-types'
import type { LinearFetchOptions, LinearSlice } from './linear-slice-contract'
import { clampLinearIssueListLimit } from '../../../../../shared/linear/issue-read-limits'
import {
  credentialDecryptionMessage,
  isIntegrationCredentialDecryptionError
} from '../../../../../shared/secure-storage/integration-credential-errors'
import { linearListIssues, linearSearchIssues } from '@/runtime/linear/runtime-linear-client'
import { getSelectedWorkspaceId, linearListCacheKey, linearSearchCacheKey } from './linear-cache'
import { inflightListRequests, inflightSearchRequests } from './linear-slice-request-state'
import {
  getLinearReadScope,
  normalizeListAttributeFilter,
  scopedLinearCacheKey
} from './linear-slice-scope'
import { openStoreLinearIssueRead } from './linear-issue-read-actions'
import { hostListsLinearIssuesByTeam } from './linear-team-choice'
import { runtimeHostStatusEntry } from '../runtime-status/views/runtime-host-status-entry'
import type { AppStoreGet, AppStoreSet } from '../../types'
import {
  evictStaleEntries,
  MAX_COLLECTION_CACHE_ENTRIES
} from '@/store/slices/cache-entry-eviction'

function throwReadError(error: unknown): never {
  console.warn('[linear] issue read failed:', error)
  if (isIntegrationCredentialDecryptionError(error)) {
    throw new Error(credentialDecryptionMessage('Linear'))
  }
  throw error
}

export function retainFailedWorkspaceIssues(
  result: LinearCollectionResult<LinearIssue>,
  cached: LinearIssue[],
  workspaceId?: string | null
): LinearCollectionResult<LinearIssue> {
  if (!result.errors?.length) {
    return result
  }
  const failed = new Set(result.errors.map((error) => error.workspaceId))
  const returned = new Set(result.items.map((item) => JSON.stringify([item.workspaceId, item.id])))
  return {
    ...result,
    items: [
      ...result.items,
      ...cached.filter(
        (issue) =>
          failed.has(issue.workspaceId ?? workspaceId ?? '') &&
          !returned.has(JSON.stringify([issue.workspaceId, issue.id]))
      )
    ]
  }
}

export function createLinearIssueListActions(
  set: AppStoreSet,
  get: AppStoreGet
): Pick<LinearSlice, 'searchLinearIssues' | 'listLinearIssues'> {
  return {
    searchLinearIssues: (query, limit = 20, options) => {
      const scope = getLinearReadScope(get().settings, options?.sourceContext)
      const workspaceId = getSelectedWorkspaceId(get().linearStatus, options)
      const teamIds = options?.teamIds
      const key = scopedLinearCacheKey(
        scope,
        linearSearchCacheKey(workspaceId, query, limit, teamIds)
      )
      return openStoreLinearIssueRead({
        set,
        scope,
        key,
        workspaceId,
        get,
        force: options?.force,
        requests: inflightSearchRequests,
        cached: get().linearSearchCache[key],
        dispatch: () =>
          linearSearchIssues(scope.settings, query, limit, workspaceId, teamIds).catch(
            throwReadError
          ),
        publish: (data) =>
          set((state) => ({
            linearSearchCache: evictStaleEntries(
              {
                ...state.linearSearchCache,
                [key]: { data, fetchedAt: Date.now() }
              },
              MAX_COLLECTION_CACHE_ENTRIES
            )
          }))
      })
    },
    listLinearIssues: (args, options?: LinearFetchOptions) => {
      const scope = getLinearReadScope(get().settings, options?.sourceContext)
      const workspaceId = getSelectedWorkspaceId(get().linearStatus, options)
      const { filter = 'assigned' } = args
      const { target } = scope
      const hostStatus =
        target.kind === 'environment'
          ? runtimeHostStatusEntry(get().runtimeStatusByEnvironmentId, target.environmentId)
          : undefined
      const teamIds = hostListsLinearIssuesByTeam(target, hostStatus) ? args.teamIds : undefined
      const limit = clampLinearIssueListLimit(args.limit)
      const attributeFilter = normalizeListAttributeFilter(args.attributeFilter)
      const key = scopedLinearCacheKey(
        scope,
        linearListCacheKey(workspaceId, filter, limit, attributeFilter, teamIds)
      )
      return openStoreLinearIssueRead({
        set,
        scope,
        key,
        workspaceId,
        get,
        force: options?.force,
        requests: inflightListRequests,
        cached: get().linearListCache[key],
        dispatch: () =>
          linearListIssues(scope.settings, filter, limit, workspaceId, attributeFilter, teamIds)
            .then((result) =>
              retainFailedWorkspaceIssues(
                result,
                get().linearListCache[key]?.data?.items ?? [],
                workspaceId
              )
            )
            .catch(throwReadError),
        publish: (data) =>
          set((state) => ({
            linearListCache: evictStaleEntries(
              {
                ...state.linearListCache,
                [key]: { data, fetchedAt: data.errors?.length ? 0 : Date.now() }
              },
              MAX_COLLECTION_CACHE_ENTRIES
            )
          }))
      })
    }
  }
}
