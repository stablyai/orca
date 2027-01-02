import { normalizeJiraStatusSelection } from '#shared/jira/jira-quick-filters'
import {
  jiraListIssuesForTarget,
  jiraSearchIssuesForTarget
} from '@/runtime/jira/runtime-jira-client'
import { rowLessSourceTarget } from '@/runtime/hosts/selection/default-creation-host'
import { isIntegrationCredentialDecryptionError } from '#shared/secure-storage/integration-credential-errors'
import type {
  JiraCollectionResult,
  JiraIssue,
  JiraSiteError,
  JiraSiteSelection
} from '#shared/jira/jira-types'
import type { JiraCollectionCacheEntry, JiraSlice } from './jira-slice-contract'
import {
  canWriteJiraReadResult,
  createJiraAbortError,
  currentJiraMutationGeneration,
  getJiraConnectionKey,
  getJiraReadScope,
  getSelectedJiraSiteId,
  inflightListRequests,
  inflightSearchRequests,
  isFreshJiraCacheEntry,
  looksLikeJiraAuthError,
  scopedJiraCacheKey,
  shouldRefreshJiraStatusAfterRead,
  type InflightJiraCollection,
  type JiraReadScope
} from './jira-read-coordination'
import type { AppStoreGet, AppStoreSet } from '../../types'
import { evictStaleEntries } from '@/store/slices/cache-entry-eviction'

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
  get: AppStoreGet,
  set: AppStoreSet,
  options: { abortable?: boolean; currentRequest: boolean; reportedKey: string | null }
): JiraCollectionResult<JiraIssue> {
  const canWrite =
    options.currentRequest && canWriteCollectionResult(scope, mutationGeneration, get)
  const earlier = options.reportedKey ? get().jiraSearchCache[options.reportedKey] : undefined
  if (options.reportedKey && canWrite && isFreshJiraCacheEntry(earlier)) {
    const marked = { [options.reportedKey]: { ...earlier, readAgain: true as const } }
    set((state) => ({ jiraSearchCache: { ...state.jiraSearchCache, ...marked } }))
  }
  if (!isIntegrationCredentialDecryptionError(error) && !looksLikeJiraAuthError(error)) {
    throw error
  }
  // Only the host knows whether the login is unreadable, refused or gone.
  if (canWrite && !shouldRefreshJiraStatusAfterRead(siteId, get().jiraStatus, options)) {
    void get().checkJiraConnection()
  }
  if (options.reportedKey) {
    throw error
  }
  return { items: [] }
}

// Plain reads can hide a missing site, so they must not stand in for one that reports it.
const REPORTED = '::reported'

/** Every reader of a shared read gets its failures, whoever started it. */
function deliverJiraCollection(
  { items, errors = [] }: JiraCollectionResult<JiraIssue>,
  onSiteErrors: ((errors: JiraSiteError[]) => void) | undefined
): JiraIssue[] {
  onSiteErrors?.(errors)
  return items
}

/** Site errors stand until the login status changes, or for as long as it still refuses every one of those sites. */
function reuseJiraCollection(
  entry: JiraCollectionCacheEntry | undefined,
  connection: string,
  { runtimeKey }: JiraReadScope,
  { jiraStatus, jiraStatusContextKey }: JiraSlice,
  onSiteErrors: ((errors: JiraSiteError[]) => void) | undefined
): JiraIssue[] | null {
  if (!isFreshJiraCacheEntry(entry)) {
    return null
  }
  const errors = entry.siteErrors ?? []
  const stillRefused = errors.every(({ siteId }) =>
    jiraStatus.sites?.some((site) => site.id === siteId && site.accessRefused)
  )
  return entry.connection === connection ||
    errors.length === 0 ||
    (stillRefused && jiraStatusContextKey === runtimeKey)
    ? deliverJiraCollection({ items: entry.data ?? [], errors }, onSiteErrors)
    : null
}

function cacheJiraCollection(
  set: AppStoreSet,
  cacheKey: string,
  { items, errors }: JiraCollectionResult<JiraIssue>,
  connection: string
): void {
  const entry = { data: items, fetchedAt: Date.now(), siteErrors: errors, connection }
  set(({ jiraSearchCache }) => ({
    jiraSearchCache: evictStaleEntries({ ...jiraSearchCache, [cacheKey]: entry })
  }))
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
      const reportSites = options?.onSiteErrors ? true : undefined
      const cacheKey = scopedJiraCacheKey(
        scope,
        `${siteId ?? 'default'}::${jql}::${limit}${reportSites ? REPORTED : ''}`
      )
      const cached = options?.force ? undefined : get().jiraSearchCache[cacheKey]
      const connection = getJiraConnectionKey(scope, get())
      const reused = reuseJiraCollection(cached, connection, scope, get(), options?.onSiteErrors)
      if (reused) {
        return reused
      }
      const inflight = inflightSearchRequests.get(cacheKey)
      const abortable = options?.signal !== undefined
      const requestMutationGeneration = currentJiraMutationGeneration()
      if (
        !abortable &&
        !options?.force &&
        inflight &&
        inflight.contextKey === scope.contextKey &&
        inflight.mutationGeneration === requestMutationGeneration &&
        (!reportSites || inflight.connection === connection)
      ) {
        return deliverJiraCollection(await inflight.promise, options?.onSiteErrors)
      }
      let entry: InflightJiraCollection
      const promise = jiraSearchIssuesForTarget(
        rowLessSourceTarget(scope.settings),
        jql,
        limit,
        siteId,
        options?.signal,
        reportSites
      )
        .then((result) => {
          if (options?.signal?.aborted) {
            throw createJiraAbortError('search')
          }
          if (
            (abortable || inflightSearchRequests.get(cacheKey) === entry) &&
            canWriteCollectionResult(scope, requestMutationGeneration, get)
          ) {
            cacheJiraCollection(set, cacheKey, result, connection)
          }
          return result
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
            get,
            set,
            {
              abortable,
              currentRequest: abortable || inflightSearchRequests.get(cacheKey) === entry,
              reportedKey: reportSites ? cacheKey : null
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
        mutationGeneration: requestMutationGeneration,
        connection
      }
      if (!abortable) {
        inflightSearchRequests.set(cacheKey, entry)
      }
      return deliverJiraCollection(await promise, options?.onSiteErrors)
    },

    listJiraIssues: async (filter = 'assigned', limit = 30, options) => {
      const scope = getJiraReadScope(get().settings, options?.sourceContext)
      const siteId = getSelectedJiraSiteId(get().jiraStatus)
      const reportSites = options?.onSiteErrors ? true : undefined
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
        `${siteId ?? 'default'}::list::${filter}::${limit}${filters ? `::${JSON.stringify(filters)}` : ''}${reportSites ? REPORTED : ''}`
      )
      const cached = options?.force ? undefined : get().jiraSearchCache[cacheKey]
      const connection = getJiraConnectionKey(scope, get())
      const reused = reuseJiraCollection(cached, connection, scope, get(), options?.onSiteErrors)
      if (reused) {
        return reused
      }
      const inflight = inflightListRequests.get(cacheKey)
      const requestMutationGeneration = currentJiraMutationGeneration()
      if (
        !options?.force &&
        inflight &&
        inflight.contextKey === scope.contextKey &&
        inflight.mutationGeneration === requestMutationGeneration &&
        (!reportSites || inflight.connection === connection)
      ) {
        return deliverJiraCollection(await inflight.promise, options?.onSiteErrors)
      }
      let entry: InflightJiraCollection
      const request = jiraListIssuesForTarget(
        rowLessSourceTarget(scope.settings),
        filter,
        limit,
        siteId,
        filters,
        reportSites
      )
      const promise = request
        .then((result) => {
          if (
            inflightListRequests.get(cacheKey) === entry &&
            canWriteCollectionResult(scope, requestMutationGeneration, get)
          ) {
            cacheJiraCollection(set, cacheKey, result, connection)
          }
          return result
        })
        .catch((error) => {
          console.warn('[jira] listJiraIssues failed:', error)
          return handleJiraCollectionReadError(
            error,
            scope,
            siteId,
            requestMutationGeneration,
            get,
            set,
            {
              currentRequest: inflightListRequests.get(cacheKey) === entry,
              reportedKey: reportSites ? cacheKey : null
            }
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
        mutationGeneration: requestMutationGeneration,
        connection
      }
      inflightListRequests.set(cacheKey, entry)
      return deliverJiraCollection(await promise, options?.onSiteErrors)
    }
  }
}
