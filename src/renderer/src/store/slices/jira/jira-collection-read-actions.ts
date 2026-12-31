import { normalizeJiraStatusSelection } from '#shared/jira/jira-quick-filters'
import { jiraListIssuesForTarget, jiraSearchIssues } from '@/runtime/jira/runtime-jira-client'
import { rowLessSourceTarget } from '@/runtime/hosts/selection/default-creation-host'
import { isIntegrationCredentialDecryptionError } from '#shared/secure-storage/integration-credential-errors'
import type { JiraIssue, JiraSiteSelection } from '#shared/jira/jira-types'
import type { JiraSlice } from './jira-slice-contract'
import {
  canWriteJiraReadResult,
  createJiraAbortError,
  currentJiraMutationGeneration,
  getJiraReadScope,
  getSelectedJiraSiteId,
  inflightListRequests,
  inflightSearchRequests,
  isFreshJiraCacheEntry,
  looksLikeJiraAuthError,
  markJiraConnectionLost,
  scopedJiraCacheKey,
  shouldRefreshJiraStatusAfterRead,
  type InflightJiraReadRequest,
  type JiraReadScope
} from './jira-read-coordination'
import type { AppStoreGet, AppStoreSet } from '../../types'
import {
  evictStaleEntries,
  MAX_COLLECTION_CACHE_ENTRIES
} from '@/store/slices/cache-entry-eviction'

type JiraCollectionReadActions = Pick<JiraSlice, 'searchJiraIssues' | 'listJiraIssues'>

function canWriteCollectionResult(
  scope: JiraReadScope,
  mutationGeneration: number,
  get: AppStoreGet
): boolean {
  return canWriteJiraReadResult(
    scope.contextKey,
    mutationGeneration,
    get().settings,
    scope.explicitSource
  )
}

function handleJiraCollectionReadError(
  error: unknown,
  scope: JiraReadScope,
  siteId: JiraSiteSelection | null | undefined,
  mutationGeneration: number,
  set: AppStoreSet,
  get: AppStoreGet,
  options: { abortable?: boolean; currentRequest: boolean }
): JiraIssue[] {
  const canWrite =
    options.currentRequest && canWriteCollectionResult(scope, mutationGeneration, get)
  if (isIntegrationCredentialDecryptionError(error) && canWrite) {
    if (!shouldRefreshJiraStatusAfterRead(siteId, get().jiraStatus, options)) {
      void get().checkJiraConnection()
    }
  } else if (looksLikeJiraAuthError(error) && canWrite) {
    markJiraConnectionLost(set, scope)
  }
  if (isIntegrationCredentialDecryptionError(error) || looksLikeJiraAuthError(error)) {
    return []
  }
  throw error
}

export function createJiraCollectionReadActions(
  set: AppStoreSet,
  get: AppStoreGet
): JiraCollectionReadActions {
  return {
    searchJiraIssues: async (jql, limit = 30, options) => {
      const scope = getJiraReadScope(get().settings, options?.sourceContext)
      const siteId =
        options && 'siteId' in options ? options.siteId : getSelectedJiraSiteId(get().jiraStatus)
      const cacheKey = scopedJiraCacheKey(scope, `${siteId ?? 'default'}::${jql}::${limit}`)
      const cached = get().jiraSearchCache[cacheKey]
      if (!options?.force && isFreshJiraCacheEntry(cached)) {
        return cached.data ?? []
      }
      const inflight = inflightSearchRequests.get(cacheKey)
      const abortable = options?.signal !== undefined
      const requestMutationGeneration = currentJiraMutationGeneration()
      if (
        !abortable &&
        !options?.force &&
        inflight &&
        inflight.contextKey === scope.contextKey &&
        inflight.mutationGeneration === requestMutationGeneration
      ) {
        return inflight.promise
      }
      let entry: InflightJiraReadRequest<JiraIssue[]>
      const promise = jiraSearchIssues(scope.settings, jql, limit, siteId, options?.signal)
        .then((issues) => {
          if (options?.signal?.aborted) {
            throw createJiraAbortError('search')
          }
          if (
            (abortable || inflightSearchRequests.get(cacheKey) === entry) &&
            canWriteCollectionResult(scope, requestMutationGeneration, get)
          ) {
            set((state) => ({
              jiraSearchCache: evictStaleEntries(
                {
                  ...state.jiraSearchCache,
                  [cacheKey]: { data: issues, fetchedAt: Date.now() }
                },
                MAX_COLLECTION_CACHE_ENTRIES
              )
            }))
          }
          return issues
        })
        .catch((error) => {
          if (options?.signal?.aborted) {
            throw error
          }
          console.warn('[jira] searchJiraIssues failed:', error)
          if (
            options?.rejectCredentialError &&
            (isIntegrationCredentialDecryptionError(error) || looksLikeJiraAuthError(error))
          ) {
            throw error
          }
          return handleJiraCollectionReadError(
            error,
            scope,
            siteId,
            requestMutationGeneration,
            set,
            get,
            {
              abortable,
              currentRequest: abortable || inflightSearchRequests.get(cacheKey) === entry
            }
          )
        })
        .finally(() => {
          if (inflightSearchRequests.get(cacheKey) === entry) {
            inflightSearchRequests.delete(cacheKey)
          }
          if (
            !options?.signal?.aborted &&
            shouldRefreshJiraStatusAfterRead(siteId, get().jiraStatus, { abortable }) &&
            canWriteCollectionResult(scope, requestMutationGeneration, get)
          ) {
            void get().checkJiraConnection()
          }
        })
      entry = {
        promise,
        contextKey: scope.contextKey,
        mutationGeneration: requestMutationGeneration
      }
      if (!abortable) {
        inflightSearchRequests.set(cacheKey, entry)
      }
      return promise
    },

    listJiraIssues: async (filter = 'assigned', limit = 30, options) => {
      const scope = getJiraReadScope(get().settings, options?.sourceContext)
      const siteId = getSelectedJiraSiteId(get().jiraStatus)
      const statuses = normalizeJiraStatusSelection(options?.filters?.statuses).sort()
      const currentSprint = options?.filters?.currentSprint === true
      const filters =
        statuses.length || currentSprint
          ? {
              ...(statuses.length ? { statuses } : {}),
              ...(currentSprint ? { currentSprint: true } : {})
            }
          : undefined
      const cacheKey = scopedJiraCacheKey(
        scope,
        `${siteId ?? 'default'}::list::${filter}::${limit}${filters ? `::${JSON.stringify(filters)}` : ''}`
      )
      const cached = get().jiraSearchCache[cacheKey]
      if (!options?.force && isFreshJiraCacheEntry(cached)) {
        return cached.data ?? []
      }
      const inflight = inflightListRequests.get(cacheKey)
      const requestMutationGeneration = currentJiraMutationGeneration()
      if (
        !options?.force &&
        inflight &&
        inflight.contextKey === scope.contextKey &&
        inflight.mutationGeneration === requestMutationGeneration
      ) {
        return inflight.promise
      }
      let entry: InflightJiraReadRequest<JiraIssue[]>
      const request = jiraListIssuesForTarget(
        rowLessSourceTarget(scope.settings),
        filter,
        limit,
        siteId,
        filters
      )
      const promise = request
        .then((issues) => {
          if (
            inflightListRequests.get(cacheKey) === entry &&
            canWriteCollectionResult(scope, requestMutationGeneration, get)
          ) {
            set((state) => ({
              jiraSearchCache: evictStaleEntries(
                {
                  ...state.jiraSearchCache,
                  [cacheKey]: { data: issues, fetchedAt: Date.now() }
                },
                MAX_COLLECTION_CACHE_ENTRIES
              )
            }))
          }
          return issues
        })
        .catch((error) => {
          console.warn('[jira] listJiraIssues failed:', error)
          return handleJiraCollectionReadError(
            error,
            scope,
            siteId,
            requestMutationGeneration,
            set,
            get,
            { currentRequest: inflightListRequests.get(cacheKey) === entry }
          )
        })
        .finally(() => {
          if (inflightListRequests.get(cacheKey) === entry) {
            inflightListRequests.delete(cacheKey)
          }
          if (
            shouldRefreshJiraStatusAfterRead(siteId, get().jiraStatus) &&
            canWriteCollectionResult(scope, requestMutationGeneration, get)
          ) {
            void get().checkJiraConnection()
          }
        })
      entry = {
        promise,
        contextKey: scope.contextKey,
        mutationGeneration: requestMutationGeneration
      }
      inflightListRequests.set(cacheKey, entry)
      return promise
    }
  }
}
