import type { ConnectionPresentationModel } from '../screen-state/use-mobile-tasks-connection-presentation'
import type { ProjectBoard } from '../project-board/use-project-board'
import { Plus, ListFilter } from 'lucide-react-native'
import { scopeGitHubTaskSearch } from '../../../../src/shared/work-items/task-github-search'
import { BottomSearchBar } from '../../components/nav-bar/BottomSearchBar'
import { PROVIDER_LABELS } from '../task-list/mobile-task-view-options'
import { mobileTasksFilterCount } from './mobile-tasks-filter-selection'
import { githubQueryFromSearchField, githubSearchFieldText } from './github-task-search-field'

function searchPlaceholder(model: ConnectionPresentationModel): string {
  const { t } = model
  switch (model.tasksView) {
    case 'board':
      return model.isGithubProjectSearch
        ? t('tasks.searchControl.viewPlaceholder', 'Search this view')
        : t('tasks.searchControl.sourcePlaceholder', 'Search {{provider}}', {
            provider: PROVIDER_LABELS[model.provider]
          })
    case 'for-you':
      return t('tasks.searchControl.yourTasksPlaceholder', 'Search your tasks')
    case 'issues':
      return t('tasks.searchControl.issuesPlaceholder', 'Search issues')
    case 'prs':
      return t('tasks.searchControl.pullRequestsPlaceholder', 'Search pull requests')
  }
}

// Filter, search and New issue sit at the bottom; the list pads by the height it covers.
export function renderMobileTasksSearchControl(
  model: ConnectionPresentationModel & ProjectBoard,
  onCoveredHeightChange: (height: number) => void
) {
  const {
    appliedGithubProjectSearch,
    applyGitHubProjectSearch,
    baseQuery,
    createSources,
    githubKind,
    githubProjectSearch,
    hostedRepos,
    linearTeams,
    insets,
    isGithubProjectSearch,
    persistTaskResumeState,
    provider,
    query,
    setAppliedQuery,
    setCreateRepoId,
    setCreateTeamId,
    setCreateSource,
    setGithubProjectSearch,
    setQuery,
    setShowCreateTask,
    setShowFilterSheet,
    t,
    taskUiReady
  } = model
  const newIssueSource =
    provider === 'linear' ? 'linear' : isGithubProjectSearch ? undefined : createSources[0]
  return (
    <BottomSearchBar
      grouped
      // GitHub's preset query is the filter sheet's; the field holds only what was typed on top of it.
      value={
        isGithubProjectSearch
          ? githubProjectSearch
          : provider === 'github'
            ? githubSearchFieldText(query, baseQuery)
            : query
      }
      onChangeText={
        isGithubProjectSearch
          ? setGithubProjectSearch
          : provider === 'github'
            ? (text) => setQuery(githubQueryFromSearchField(text, baseQuery))
            : setQuery
      }
      placeholder={searchPlaceholder(model)}
      bottomInset={insets.bottom}
      leading={{
        icon: ListFilter,
        accessibilityLabel: t('tasks.searchControl.filter', 'Filter'),
        onPress: () => setShowFilterSheet(true),
        disabled: !taskUiReady,
        badge: mobileTasksFilterCount(model)
      }}
      leadingWithSearch
      onCoveredHeightChange={onCoveredHeightChange}
      // What the tab lists by itself is not a search; Project’s explicit empty filter must not leave Clear visible forever.
      hasSearch={
        isGithubProjectSearch
          ? githubProjectSearch.length > 0 ||
            (appliedGithubProjectSearch !== undefined && appliedGithubProjectSearch.length > 0)
          : provider === 'github'
            ? model.hasSearch
            : undefined
      }
      editable={taskUiReady}
      onSubmitEditing={() => {
        if (!taskUiReady) {
          return
        }
        if (isGithubProjectSearch) {
          applyGitHubProjectSearch()
          return
        }
        const nextQuery =
          provider === 'github' ? scopeGitHubTaskSearch(query, githubKind) : query.trim()
        if (provider !== 'github') {
          setQuery(nextQuery)
        }
        setAppliedQuery(nextQuery)
        if (provider === 'linear') {
          persistTaskResumeState({ linearQuery: nextQuery.trim() })
        }
      }}
      onBlur={() => {
        if (isGithubProjectSearch) {
          applyGitHubProjectSearch()
        }
      }}
      onClear={() => clearMobileTasksSearch(model)}
      primary={
        newIssueSource
          ? {
              icon: Plus,
              accessibilityLabel: t('tasks.tasksCreateDrawers.newIssue', 'New issue'),
              disabled: !taskUiReady,
              onPress: () => {
                setCreateSource(newIssueSource)
                setCreateRepoId((current) =>
                  hostedRepos.some((repo) => repo.id === current)
                    ? current
                    : (hostedRepos[0]?.id ?? null)
                )
                // Teams still loading can't tell yet whether the picked one is gone.
                setCreateTeamId((current) =>
                  linearTeams.length === 0 || linearTeams.some((team) => team.id === current)
                    ? current
                    : null
                )
                setShowCreateTask(true)
              },
              plain: true
            }
          : undefined
      }
    />
  )
}

// Project Clear means unfiltered.
export function clearMobileTasksSearch(model: ConnectionPresentationModel & ProjectBoard) {
  const {
    githubProjectTable,
    isGithubProjectSearch,
    setAppliedGithubProjectSearch,
    setGithubProjectSearch
  } = model
  if (isGithubProjectSearch) {
    const viewFilter = githubProjectTable?.selectedView.filter ?? ''
    setGithubProjectSearch('')
    // Undefined uses the view default; empty string explicitly removes filtering.
    setAppliedGithubProjectSearch(viewFilter ? '' : undefined)
    return
  }
  clearMobileTasksListSearch(model)
}

// A tab goes back to all it lists, and Linear persists an empty resume.
export function clearMobileTasksListSearch(model: ConnectionPresentationModel) {
  const { baseQuery, persistTaskResumeState, provider, setAppliedQuery, setQuery } = model
  if (provider === 'github') {
    setQuery(baseQuery)
    setAppliedQuery(baseQuery)
    return
  }
  setQuery('')
  setAppliedQuery('')
  if (provider === 'linear') {
    persistTaskResumeState({ linearQuery: '' })
  }
}
