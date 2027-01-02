import type { TaskPageGroups } from '../../task-page-groups'
import { appStoreActions } from '@/store/actions'
import { translate } from '@/i18n/i18n'
import {
  buildJiraStatusCatalog,
  getJiraStatusCatalogScopeKey
} from '../filters/task-page-jira-status-catalog'
import { useEffect, useMemo, useRef } from 'react'
import {
  getSingleJiraProjectScope,
  getTaskPageJiraStatusOrderScopeKey,
  getTaskPageJiraStatusOrderRuntimeScopeKey,
  loadTaskPageJiraProjectStatusOrder
} from '@/components/task-page/jira/listing/task-page-jira-status-order'
import { createTaskPageJiraLoadFailureState } from '@/components/task-page/jira/listing/task-page-jira-load-state'
import type { JiraConnectionStatus, JiraSiteError } from '#shared/jira/jira-types'
import { isBareJiraIssueNumber } from '#shared/jira/jira-search-input-jql'
import { useTaskSearchDebouncedApply } from '../../use-task-search-debounced-apply'
import { loadTaskPageJiraIssues } from './task-page-jira-list-request'
import { ipcOrRuntimeTargetForHostId } from '@/runtime/rpc/targets/runtime-client-target'

function jiraLoginWorksAgain(
  before: JiraConnectionStatus,
  now: JiraConnectionStatus,
  selectedSiteId: string | null
): boolean {
  const earlier = before.sites ?? []
  const refusedNow = new Map(now.sites?.map((site) => [site.id, site.accessRefused === true]))
  const acceptedAgain = earlier.some(
    (site) =>
      site.accessRefused &&
      refusedNow.get(site.id) === false &&
      (selectedSiteId === 'all' || site.id === selectedSiteId)
  )
  // The status doesn't say whose login was unreadable, so a removed site may have taken the error with it.
  const readableAgain =
    before.credentialError !== undefined &&
    now.credentialError === undefined &&
    earlier.length > 0 &&
    earlier.every((site) => refusedNow.has(site.id))
  return acceptedAgain || readableAgain
}

export function useTaskPageJiraListEffects(
  groups: Pick<
    TaskPageGroups,
    | 'providerStatus'
    | 'accountScope'
    | 'sourceState'
    | 'sourceHosts'
    | 'resumeState'
    | 'jiraDetail'
    | 'jiraSavedFilterState'
    | 'jiraFavouriteState'
    | 'jiraQuickFilterState'
    | 'jiraSearch'
    | 'jiraView'
    | 'jiraLoad'
    | 'jiraProjectList'
    | 'jiraProjectPick'
    | 'jiraListing'
  >
) {
  const { jiraConnected, jiraStatus, jiraStatusContextKey } = groups.providerStatus
  const { selectedJiraSiteId } = groups.accountScope
  const { taskSource } = groups.sourceState
  const { accountBackedTaskSourceHostId, jiraTaskSourceContext, jiraTaskSourceScopeKey } =
    groups.sourceHosts
  const { jiraSearchPersistReadyRef, taskResumeApplied } = groups.resumeState
  const { selectedJiraIssueKey, setSelectedJiraIssue } = groups.jiraDetail
  const { jiraActiveSavedFilterId, jiraSavedFilters, jiraSavedFiltersLoading } =
    groups.jiraSavedFilterState
  const { jiraFavouriteFilter } = groups.jiraFavouriteState
  const { selectedJiraStatuses, jiraQuickFiltersLoading, setJiraStatusCatalog } =
    groups.jiraQuickFilterState
  const {
    jiraHasWorkspace,
    jiraSearchInput,
    appliedJiraSearch,
    setAppliedJiraSearch,
    activeJiraPreset,
    jiraCurrentSprint
  } = groups.jiraSearch
  const { setJiraProjectStatusOrder } = groups.jiraView
  const {
    setJiraIssues,
    setJiraLoading,
    setJiraError,
    setJiraSiteErrors,
    setJiraErrorDetailsOpen,
    setJiraJqlRejection,
    jiraRefreshNonce,
    setJiraRefreshNonce
  } = groups.jiraLoad
  const { availableJiraProjects, jiraProjectsLoading } = groups.jiraProjectList
  const { jiraProjectFilter } = groups.jiraProjectPick
  const { linkedJiraIssueRefs, linkedJiraIssueRefsSignature } = groups.jiraListing
  const { setTaskResumeState } = appStoreActions
  const statusOrderOwner = useMemo(
    () =>
      ipcOrRuntimeTargetForHostId(jiraTaskSourceContext?.hostId ?? accountBackedTaskSourceHostId),
    [accountBackedTaskSourceHostId, jiraTaskSourceContext]
  )
  const statusOrderRuntimeScopeKey = getTaskPageJiraStatusOrderRuntimeScopeKey(
    jiraTaskSourceScopeKey,
    statusOrderOwner
  )
  useTaskSearchDebouncedApply(jiraSearchInput, taskResumeApplied, setAppliedJiraSearch)
  useEffect(() => {
    if (!taskResumeApplied) {
      return
    }
    if (!jiraSearchPersistReadyRef.current) {
      jiraSearchPersistReadyRef.current = true
      return
    }
    setTaskResumeState({ jiraQuery: appliedJiraSearch.trim() })
  }, [appliedJiraSearch, setTaskResumeState, taskResumeApplied, jiraSearchPersistReadyRef])
  const favourite = jiraHasWorkspace ? null : jiraFavouriteFilter
  const savedJql = jiraHasWorkspace
    ? undefined
    : jiraSavedFilters.find((filter) => filter.id === jiraActiveSavedFilterId)?.jql
  const waitingForSavedFilters = !jiraHasWorkspace && jiraSavedFiltersLoading
  const jiraRemoteSearch = jiraHasWorkspace ? '' : (favourite?.jql ?? appliedJiraSearch)
  // Why: only bare-number searches use the project list, so its reloads don't refetch other searches.
  const jiraKeyLookupProjects =
    !jiraProjectFilter && isBareJiraIssueNumber(jiraRemoteSearch) ? availableJiraProjects : null
  const waitingForJiraProjects = jiraKeyLookupProjects !== null && jiraProjectsLoading
  const previousJiraStatusRef = useRef({ host: jiraStatusContextKey, status: jiraStatus })
  useEffect(() => {
    const { host, status: before } = previousJiraStatusRef.current
    previousJiraStatusRef.current = { host: jiraStatusContextKey, status: jiraStatus }
    // Another host and a reconnect both clear the connection first, and the load below runs again by itself.
    if (host === null || host !== jiraStatusContextKey) {
      return
    }
    if (jiraLoginWorksAgain(before, jiraStatus, selectedJiraSiteId)) {
      setJiraRefreshNonce((nonce) => nonce + 1)
    }
  }, [jiraStatus, jiraStatusContextKey, selectedJiraSiteId, setJiraRefreshNonce])
  const previousJiraRefreshNonceRef = useRef(jiraRefreshNonce)
  useEffect(() => {
    if (!taskResumeApplied) {
      return
    }
    if (taskSource !== 'jira') {
      return
    }
    if (!jiraConnected || waitingForSavedFilters || jiraQuickFiltersLoading) {
      return
    }
    setJiraLoading(true)
    setJiraError(null)
    setJiraJqlRejection(null)
    setJiraErrorDetailsOpen(false)
    if (waitingForJiraProjects) {
      return
    }
    const force = previousJiraRefreshNonceRef.current !== jiraRefreshNonce
    previousJiraRefreshNonceRef.current = jiraRefreshNonce
    let cancelled = false
    let queryTooLong = false
    const siteErrors = new Map<string, JiraSiteError>()
    const trimmed = jiraRemoteSearch.trim()
    void loadTaskPageJiraIssues({
      linkedRefs: jiraHasWorkspace ? linkedJiraIssueRefs : null,
      query: trimmed,
      favourite,
      isSavedJql: savedJql === trimmed,
      preset: activeJiraPreset,
      statuses: selectedJiraStatuses,
      currentSprint: jiraCurrentSprint,
      projectFilter: jiraProjectFilter,
      keyLookupProjects: jiraKeyLookupProjects,
      selectedSiteId: selectedJiraSiteId,
      sourceContext: jiraTaskSourceContext,
      force,
      onQueryTooLong: () => {
        queryTooLong = true
      },
      onSiteErrors: (errors) => {
        for (const error of errors) {
          siteErrors.set(error.siteId, error)
        }
      }
    })
      .then((result) => {
        const { issues, jqlRejection } = result
        if (cancelled) {
          return
        }
        setJiraError(result.error)
        setJiraSiteErrors([...siteErrors.values()])
        if (!jiraHasWorkspace && !trimmed && selectedJiraStatuses.length === 0) {
          setJiraStatusCatalog({
            scopeKey: getJiraStatusCatalogScopeKey(
              jiraTaskSourceScopeKey,
              selectedJiraSiteId,
              activeJiraPreset,
              jiraProjectFilter
            ),
            items: buildJiraStatusCatalog(issues)
          })
        }
        setJiraIssues(issues)
        setJiraJqlRejection(jqlRejection)
        setJiraLoading(false)
        const projectScope = getSingleJiraProjectScope(issues)
        if (!projectScope || !statusOrderOwner) {
          return
        }
        const statusOrderScopeKey = getTaskPageJiraStatusOrderScopeKey(
          statusOrderRuntimeScopeKey,
          projectScope
        )
        void loadTaskPageJiraProjectStatusOrder(
          statusOrderOwner,
          statusOrderRuntimeScopeKey,
          projectScope
        ).then((order) => {
          if (!cancelled) {
            setJiraProjectStatusOrder({
              order,
              scopeKey: statusOrderScopeKey
            })
          }
        })
      })
      .catch((err) => {
        if (cancelled) {
          return
        }
        const failureState = createTaskPageJiraLoadFailureState(err)
        setJiraIssues(failureState.issues)
        setJiraSiteErrors([])
        setJiraError(
          queryTooLong
            ? {
                title: translate(
                  'jira.board.queryTooLong',
                  'The Jira query is too long. Shorten the query or clear filters.'
                ),
                details: null,
                loginHint: null
              }
            : failureState.error
        )
        setJiraLoading(false)
      })
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- linkedJiraIssueRefsSignature stands in for the refs array, which re-derives on unrelated workspace churn; store actions and setters are stable.
  }, [
    taskSource,
    jiraConnected,
    selectedJiraSiteId,
    jiraRemoteSearch,
    activeJiraPreset,
    jiraHasWorkspace,
    linkedJiraIssueRefsSignature,
    jiraCurrentSprint,
    jiraProjectFilter,
    jiraKeyLookupProjects,
    waitingForJiraProjects,
    jiraRefreshNonce,
    savedJql,
    waitingForSavedFilters,
    selectedJiraStatuses,
    jiraQuickFiltersLoading,
    favourite,
    taskResumeApplied,
    jiraTaskSourceContext,
    jiraTaskSourceScopeKey,
    statusOrderOwner,
    statusOrderRuntimeScopeKey
  ])
  useEffect(() => {
    // Only a just-created issue is selected here, and the current list may not include it, so the
    // list never closes it. A disconnect does, also when the new issue's read lands after it.
    if (!taskResumeApplied || taskSource !== 'jira' || jiraConnected || !selectedJiraIssueKey) {
      return
    }
    setSelectedJiraIssue(null)
  }, [jiraConnected, selectedJiraIssueKey, setSelectedJiraIssue, taskResumeApplied, taskSource])

  // Linear string IDs need the provider-generic numeric placeholder 0.
}
