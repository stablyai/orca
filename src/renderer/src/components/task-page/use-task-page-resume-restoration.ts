import type { TaskPageGroups } from './task-page-groups'
import { appStoreActions } from '@/store/actions'
import { useEffect } from 'react'
import { resolveVisibleTaskProvider } from '../../../../shared/work-items/task-providers'
import { resolveGitHubLandingPreset } from '../../../../shared/work-items/task-github-search'
import { getTaskPresetQuery } from '../../../../shared/work-items/task-preset-query'
import { loadLinearIssueView } from './linear/filters/linear-issue-view-storage'
import { translate } from '@/i18n/i18n'
export function useTaskPageResumeRestoration(
  groups: Pick<
    TaskPageGroups,
    | 'taskPage'
    | 'providerStatus'
    | 'repoScope'
    | 'listOptions'
    | 'sourceState'
    | 'sourceHosts'
    | 'resumeState'
    | 'githubModeState'
    | 'githubSearch'
    | 'linearIssueList'
    | 'linearFilterState'
    | 'linearProjectList'
    | 'linearView'
    | 'linearProject'
    | 'linearRequests'
    | 'linearCustomViews'
    | 'jiraSearch'
  >
) {
  const { settings, persistedUIReady, taskResumeState, pageData } = groups.taskPage
  const { linearConnected } = groups.providerStatus
  const { resolvedInitialSelection, setRepoSelection } = groups.repoScope
  const { visibleTaskProviders } = groups.listOptions
  const { taskSource, setTaskSource } = groups.sourceState
  const { linearTaskSourceContext } = groups.sourceHosts
  const { taskResumeAppliedRef, taskResumeApplied, setTaskResumeApplied } = groups.resumeState
  const { setGithubMode } = groups.githubModeState
  const { setTaskSearchInput, setAppliedTaskSearch, setActiveTaskPreset } = groups.githubSearch
  const { setLinearSearchInput, setAppliedLinearSearch } = groups.linearIssueList
  const { setLinearIssueFiltersByWorkspaceId } = groups.linearFilterState
  const { setLinearProjectsError } = groups.linearProjectList
  const {
    setLinearMode,
    setLinearViewMode,
    setLinearGroupBy,
    setLinearOrderBy,
    setLinearDisplayProperties,
    setLinearTeamPropertyTouched
  } = groups.linearView
  const { setSelectedLinearProject, setSelectedLinearProjectDetail } = groups.linearProject
  const { linearContextResumeAttemptedRef } = groups.linearRequests
  const {
    setLinearCustomViewsLoading,
    setLinearCustomViewsError,
    setSelectedLinearCustomView,
    setLinearProjectParentView
  } = groups.linearCustomViews
  const { setJiraSearchInput, setAppliedJiraSearch, setActiveJiraPreset } = groups.jiraSearch
  const { setTaskResumeState, fetchLinearProject, listLinearCustomViews, fetchLinearCustomView } =
    appStoreActions
  useEffect(() => {
    if (taskResumeAppliedRef.current || !persistedUIReady || !settings) {
      return
    }
    setTaskSource(
      resolveVisibleTaskProvider(
        pageData.taskSource ?? settings.defaultTaskSource,
        visibleTaskProviders
      )
    )
    setRepoSelection(resolvedInitialSelection)
    const nextGithubMode = taskResumeState?.githubMode ?? 'items'
    setGithubMode(nextGithubMode)
    const preset = taskResumeState?.githubItemsPreset
    if (preset === null) {
      const query = taskResumeState?.githubItemsQuery ?? ''
      setTaskSearchInput(query)
      setAppliedTaskSearch(query)
      setActiveTaskPreset(null)
    } else {
      const presetId = resolveGitHubLandingPreset(preset, settings.defaultTaskViewPreset)
      const query = getTaskPresetQuery(presetId)
      setTaskSearchInput(query)
      setAppliedTaskSearch(query)
      setActiveTaskPreset(presetId)
    }
    const linearQuery = taskResumeState?.linearQuery ?? ''
    setLinearMode(taskResumeState?.linearMode ?? 'issues')
    setLinearSearchInput(linearQuery)
    setAppliedLinearSearch(linearQuery)
    const linearIssueView = loadLinearIssueView()
    setLinearViewMode(linearIssueView.viewMode)
    setLinearGroupBy(linearIssueView.groupBy)
    setLinearOrderBy(linearIssueView.orderBy)
    setLinearDisplayProperties(new Set(linearIssueView.displayProperties))
    setLinearTeamPropertyTouched(linearIssueView.teamPropertyTouched)
    setLinearIssueFiltersByWorkspaceId(linearIssueView.filtersByWorkspaceId)
    const jiraPreset = taskResumeState?.jiraPreset ?? 'assigned'
    const jiraQuery = taskResumeState?.jiraQuery ?? ''
    setActiveJiraPreset(jiraPreset)
    setJiraSearchInput(jiraQuery)
    setAppliedJiraSearch(jiraQuery)

    // Restore async-hydrated context once so later source/filter choices remain local.
    taskResumeAppliedRef.current = true
    setTaskResumeApplied(true)
  }, [
    persistedUIReady,
    settings,
    pageData.taskSource,
    resolvedInitialSelection,
    taskResumeState,
    visibleTaskProviders,
    setTaskSearchInput,
    setActiveTaskPreset,
    taskResumeAppliedRef,
    setActiveJiraPreset,
    setLinearMode,
    setLinearSearchInput,
    setAppliedLinearSearch,
    setAppliedTaskSearch,
    setTaskSource,
    setJiraSearchInput,
    setLinearOrderBy,
    setRepoSelection,
    setLinearDisplayProperties,
    setLinearIssueFiltersByWorkspaceId,
    setGithubMode,
    setLinearTeamPropertyTouched,
    setAppliedJiraSearch,
    setTaskResumeApplied,
    setLinearGroupBy,
    setLinearViewMode
  ])
  useEffect(() => {
    const context = taskResumeState?.linearContext
    if (
      linearContextResumeAttemptedRef.current ||
      !taskResumeApplied ||
      taskSource !== 'linear' ||
      !linearConnected ||
      !context
    ) {
      return
    }
    linearContextResumeAttemptedRef.current = true
    let cancelled = false
    if (context.kind === 'project') {
      void fetchLinearProject(context.id, context.workspaceId, {
        force: true,
        sourceContext: linearTaskSourceContext
      })
        .then((project) => {
          if (cancelled) {
            return
          }
          if (!project) {
            setSelectedLinearProject(null)
            setSelectedLinearProjectDetail(null)
            setLinearProjectParentView(null)
            setLinearProjectsError(
              translate(
                'auto.components.TaskPage.resumeRestoration.linearProjectNotFound',
                'Saved Linear project was not found.'
              )
            )
            setTaskResumeState({
              linearContext: undefined
            })
            return
          }
          setSelectedLinearProject(project)
          setSelectedLinearProjectDetail(project)
          setLinearMode('projects')
        })
        .catch(() => {
          if (!cancelled) {
            setSelectedLinearProject(null)
            setSelectedLinearProjectDetail(null)
            setLinearProjectParentView(null)
            setLinearProjectsError(
              translate(
                'auto.components.TaskPage.resumeRestoration.linearProjectRestoreFailed',
                'Failed to restore saved Linear project.'
              )
            )
            setTaskResumeState({
              linearContext: undefined
            })
          }
        })
      return () => {
        cancelled = true
      }
    }
    if (context.kind === 'view' && context.model) {
      setLinearMode('views')
      setLinearCustomViewsLoading(true)
      setLinearCustomViewsError(null)
      void fetchLinearCustomView(context.id, context.workspaceId, context.model, {
        force: true,
        sourceContext: linearTaskSourceContext
      })
        .then((restoredView) => {
          if (cancelled) {
            return
          }
          setLinearCustomViewsLoading(false)
          if (!restoredView) {
            setSelectedLinearCustomView(null)
            setLinearCustomViewsError(
              translate(
                'auto.components.TaskPage.resumeRestoration.linearViewNotFound',
                'Saved Linear view was not found.'
              )
            )
            setTaskResumeState({
              linearContext: undefined
            })
            return
          }
          setSelectedLinearCustomView(restoredView)
        })
        .catch(() => {
          if (!cancelled) {
            setSelectedLinearCustomView(null)
            setLinearCustomViewsLoading(false)
            setLinearCustomViewsError(
              translate(
                'auto.components.TaskPage.resumeRestoration.linearViewRestoreFailed',
                'Failed to restore saved Linear view.'
              )
            )
            setTaskResumeState({
              linearContext: undefined
            })
          }
        })
      return () => {
        cancelled = true
      }
    }
    return undefined
  }, [
    fetchLinearCustomView,
    fetchLinearProject,
    listLinearCustomViews,
    linearConnected,
    linearTaskSourceContext,
    setTaskResumeState,
    taskResumeApplied,
    taskResumeState?.linearContext,
    taskSource,
    setSelectedLinearCustomView,
    setLinearCustomViewsError,
    setSelectedLinearProject,
    linearContextResumeAttemptedRef,
    setLinearProjectParentView,
    setLinearProjectsError,
    setLinearMode,
    setSelectedLinearProjectDetail,
    setLinearCustomViewsLoading
  ])

  // Fetch all teams; the current issue window may contain only a subset.
}
