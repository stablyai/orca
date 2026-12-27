import type { TaskPageGroups } from '../../task-page-groups'
import { appStoreActions } from '@/store/actions'
import { translate } from '@/i18n/i18n'
import { isRuntimeProviderSearchQueryWithinLimit } from '@/runtime/issue-search/runtime-provider-search-bounds'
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
import { searchScopedTaskPageJiraIssues } from '@/components/task-page/jira/listing/task-page-jira-scoped-search'
import { isBareJiraIssueNumber } from '../../../../../../shared/jira/jira-search-input-jql'
import { JIRA_ITEM_LIMIT } from '../../task-page-source-context'
import { useTaskSearchDebouncedApply } from '../../use-task-search-debounced-apply'
import { readLinkedJiraIssues } from './task-page-jira-linked-issues'
import { ipcOrRuntimeTargetForHostId } from '@/runtime/rpc/targets/runtime-client-target'
import { searchJiraPreset } from '../../../../../../shared/jira/jira-preset-jql'
import { restrictJiraQueryToProject } from '../../../../../../shared/jira/jira-project-reference'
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
  const { jiraConnected } = groups.providerStatus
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
    setJiraErrorDetailsOpen,
    setJiraJqlRejection,
    jiraRefreshNonce
  } = groups.jiraLoad
  const { availableJiraProjects, jiraProjectsLoading } = groups.jiraProjectList
  const { jiraProjectFilter } = groups.jiraProjectPick
  const { linkedJiraIssueRefs, linkedJiraIssueRefsSignature } = groups.jiraListing
  const { setTaskResumeState, searchJiraIssues, listJiraIssues } = appStoreActions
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
  const jiraRemoteSearch = jiraHasWorkspace ? '' : (favourite?.jql ?? appliedJiraSearch)
  // Why: only bare-number searches use the project list, so its reloads don't refetch other searches.
  const jiraKeyLookupProjects =
    !jiraProjectFilter && isBareJiraIssueNumber(jiraRemoteSearch) ? availableJiraProjects : null
  const waitingForJiraProjects = jiraKeyLookupProjects !== null && jiraProjectsLoading
  const previousJiraRefreshNonceRef = useRef(jiraRefreshNonce)
  useEffect(() => {
    if (!taskResumeApplied) {
      return
    }
    if (taskSource !== 'jira') {
      return
    }
    if (!jiraConnected || jiraSavedFiltersLoading || jiraQuickFiltersLoading) {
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
    const trimmed = jiraRemoteSearch.trim()
    const savedFilter = jiraSavedFilters.find((filter) => filter.id === jiraActiveSavedFilterId)
    const exactSavedJql = savedFilter?.jql === trimmed
    const searchWithinLimit = async (query: string, siteId?: string) => {
      if (
        favourite &&
        (!jiraTaskSourceContext ||
          selectedJiraSiteId !== favourite.siteId ||
          (jiraProjectFilter && jiraProjectFilter.siteId !== favourite.siteId))
      ) {
        throw new Error(
          translate(
            'jira.favourites.siteMismatch',
            'Choose a project from the favourite’s Jira site, or clear the project filter.'
          )
        )
      }
      if (!isRuntimeProviderSearchQueryWithinLimit(query)) {
        queryTooLong = true
        throw new Error('Query exceeds the request limit.')
      }
      return searchJiraIssues(query, JIRA_ITEM_LIMIT, {
        sourceContext: jiraTaskSourceContext,
        ...(favourite
          ? { siteId: favourite.siteId }
          : jiraProjectFilter
            ? { siteId: jiraProjectFilter.siteId }
            : siteId
              ? { siteId }
              : {}),
        force
      })
    }
    const request = jiraHasWorkspace
      ? readLinkedJiraIssues(linkedJiraIssueRefs, searchJiraIssues, jiraTaskSourceContext, force)
      : trimmed.length > 0
        ? searchScopedTaskPageJiraIssues(
            trimmed,
            searchWithinLimit,
            favourite || exactSavedJql ? 'jql' : 'input',
            jiraCurrentSprint,
            jiraProjectFilter,
            jiraKeyLookupProjects,
            selectedJiraSiteId,
            JIRA_ITEM_LIMIT
          ).then((result) => ({ ...result, error: null }))
        : jiraProjectFilter
          ? // Why: site authType is optional from older runtimes, so this path can't tell Server from
            // Cloud and retries on any statusCategory rejection; harmless since Cloud never rejects it.
            searchJiraPreset(
              activeJiraPreset,
              { statuses: selectedJiraStatuses, currentSprint: jiraCurrentSprint },
              (jql) => searchWithinLimit(restrictJiraQueryToProject(jql, jiraProjectFilter))
            ).then((issues) => ({ issues, jqlRejection: null, error: null }))
          : listJiraIssues(activeJiraPreset, JIRA_ITEM_LIMIT, {
              sourceContext: jiraTaskSourceContext,
              force,
              ...(selectedJiraStatuses.length || jiraCurrentSprint
                ? {
                    filters: {
                      ...(selectedJiraStatuses.length ? { statuses: selectedJiraStatuses } : {}),
                      ...(jiraCurrentSprint ? { currentSprint: true } : {})
                    }
                  }
                : {})
            }).then((issues) => ({ issues, jqlRejection: null, error: null }))
    void request
      .then((result) => {
        const { issues, jqlRejection } = result
        if (cancelled) {
          return
        }
        setJiraError(result.error)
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
        setJiraError(
          queryTooLong
            ? {
                title: translate(
                  'jira.board.queryTooLong',
                  'The Jira query is too long. Shorten the query or clear filters.'
                ),
                details: null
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
    jiraActiveSavedFilterId,
    jiraSavedFilters,
    jiraSavedFiltersLoading,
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
