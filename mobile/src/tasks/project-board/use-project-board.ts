import { useCallback, useEffect } from 'react'
import { githubProjectIdentityKey } from '#shared/github/projects/project-identity'
import { useAskedRefresh } from '../../components/list/use-asked-refresh'
import type { TaskPaginationActionsModel } from '../task-list/use-mobile-tasks-task-pagination-actions'
import { dropFailedGitHubRepoSlugEntries } from './github-project-repo-match'
import { useMobileTasksProjectLoadingActions } from './use-mobile-tasks-project-loading-actions'
import type { ProjectBoardRepositories } from './use-project-board-repositories'
import { useProjectBoardChoices } from './use-project-board-choices'
import { useProjectBoardRows } from './use-project-board-rows'
import { useProjectBoardSettings } from './use-project-board-settings'
import type { ProjectBoardState } from './use-project-board-state'

/** What the board takes from the Tasks screen; nothing else of the screen reaches it. */
type ProjectBoardScreen = Pick<
  TaskPaginationActionsModel,
  | 'client'
  | 'connState'
  | 'githubMode'
  | 'githubRepoSlugCache'
  | 'hostedRepos'
  | 'keepSettings'
  | 'persistTaskResumeState'
  | 'provider'
  | 'refreshTasks'
  | 'setGithubRepoSlugCache'
  | 'taskStateHydrated'
  | 'tasksSupported'
  | 'taskUiReady'
>

/** Owns the GitHub project board: which project and view is open, its table, and its pickers. */
export function useProjectBoard(
  screen: ProjectBoardScreen,
  state: ProjectBoardState,
  repositories: ProjectBoardRepositories
) {
  const rows = useProjectBoardRows(screen, state, repositories)
  const choices = useProjectBoardChoices({ ...state, ...repositories, ...rows })
  const settings = useProjectBoardSettings(screen, state, rows.githubProjectFieldVisibilityScope)
  const loading = useMobileTasksProjectLoadingActions({
    ...screen,
    ...state,
    ...repositories,
    ...rows,
    ...settings
  })
  const { githubMode, provider, refreshTasks, setGithubRepoSlugCache, taskUiReady } = screen
  const {
    appliedGithubProjectSearch,
    githubProjectSearch,
    githubProjectTable,
    setAppliedGithubProjectSearch,
    showGitHubProjectPicker
  } = state
  const { activeGitHubProject } = repositories
  const { activeGitHubProjectViewId } = rows
  const {
    cancelGitHubProjectAdd,
    clearActiveGitHubProject,
    loadGitHubProjects,
    loadGitHubProjectTable,
    retryGitHubProjectPick,
    selectGitHubProject
  } = loading
  const pending = state.pendingGitHubProjectViewSelection
  const lookupPaused = Boolean(
    pending?.activeLookupKey &&
    pending.activeLookupKey === rows.activeGitHubProjectKey &&
    !activeGitHubProjectViewId &&
    githubProjectIdentityKey(pending.project) !== pending.activeLookupKey
  )
  const loadActiveGitHubProject = useCallback(
    (refresh = false) => {
      if (lookupPaused) {
        return
      }
      return activeGitHubProject && !activeGitHubProjectViewId
        ? selectGitHubProject(activeGitHubProject, 'active')
        : loadGitHubProjectTable({ queryOverride: appliedGithubProjectSearch, refresh })
    },
    [
      activeGitHubProject,
      activeGitHubProjectViewId,
      appliedGithubProjectSearch,
      loadGitHubProjectTable,
      lookupPaused,
      selectGitHubProject
    ]
  )

  const refreshGitHubProject = useCallback(() => {
    setGithubRepoSlugCache(dropFailedGitHubRepoSlugEntries)
    return Promise.all([
      refreshTasks(),
      activeGitHubProject ? loadActiveGitHubProject(true) : retryGitHubProjectPick()
    ])
  }, [activeGitHubProject, loadActiveGitHubProject, refreshTasks, retryGitHubProjectPick])
  const [pullingBoard, pullBoard] = useAskedRefresh(refreshGitHubProject)

  useEffect(() => {
    if (taskUiReady && !activeGitHubProject) {
      clearActiveGitHubProject()
    }
  }, [activeGitHubProject, clearActiveGitHubProject, taskUiReady])

  useEffect(() => {
    if (!taskUiReady || provider !== 'github' || githubMode !== 'project') {
      return
    }
    if (activeGitHubProject) {
      void loadActiveGitHubProject()
    } else {
      void loadGitHubProjects()
    }
  }, [
    activeGitHubProject,
    githubMode,
    loadActiveGitHubProject,
    loadGitHubProjects,
    provider,
    taskUiReady
  ])

  useEffect(() => {
    if (!taskUiReady || !showGitHubProjectPicker) {
      return
    }
    void loadGitHubProjects()
    return cancelGitHubProjectAdd
  }, [cancelGitHubProjectAdd, loadGitHubProjects, showGitHubProjectPicker, taskUiReady])

  const applyGitHubProjectSearch = useCallback(() => {
    const viewFilter = githubProjectTable?.selectedView.filter ?? ''
    const next = githubProjectSearch
    setAppliedGithubProjectSearch(next === viewFilter ? undefined : next)
  }, [githubProjectSearch, githubProjectTable?.selectedView.filter])
  return {
    ...state,
    ...repositories,
    ...rows,
    ...choices,
    ...settings,
    ...loading,
    refreshGitHubProject,
    pullingBoard,
    pullBoard,
    applyGitHubProjectSearch
  }
}

/** Not for the sheets: what only loading, hydration and the owner itself write. */
type NotForSheets =
  | 'clearActiveGitHubProject'
  | 'closeBoardPickers'
  | 'githubProjectFieldVisibilityScope'
  | 'githubProjectHiddenFieldIdsByView'
  | 'collapsedGitHubProjectGroups'
  | 'loadGitHubProjectTable'
  | 'loadGitHubProjectViews'
  | 'retryGitHubProjectPick'
  | 'setGithubProjectHiddenFieldIdsByView'
  | 'setGithubProjectPartialFailures'
  | 'setGithubProjectPasteBusy'
  | 'setGithubProjects'
  | 'setGithubProjectsLoad'
  | 'setGithubProjectSettings'
  | 'setGithubProjectViews'

export type ProjectBoard = Omit<ReturnType<typeof useProjectBoard>, NotForSheets>
