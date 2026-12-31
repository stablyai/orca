import type { ConnectionPresentationModel } from '../screen-state/use-mobile-tasks-connection-presentation'
import type { ProjectBoard } from '../project-board/use-project-board'
import type { TaskProvider } from '#shared/work-items/task-providers'
import { scopeGitHubTaskSearch } from '#shared/work-items/task-github-search'
import { hasExplicitTaskScope, parseTaskQuery } from '#shared/work-items/task-query'
import { translate } from '../../i18n/mobile-i18n'
import { linearWorkspaceSelect } from '../screen-state/mobile-task-runtime-operations'
import {
  TrackerAccountDestinationError,
  trackerAccountWriteClient
} from '../task-list/tracker-account-host'
import { taskBaseQuery, type TasksTab, type TaskState } from '../task-list/task-view'
import type { GitHubTaskKind, LinearFilter } from '../mobile-tasks-view-state-types'
import { githubSearchFieldText, withoutTabQualifiers } from './github-task-search-field'

type TaskFilterModel = ConnectionPresentationModel
type BoardSort = Pick<ProjectBoard, 'githubProjectSortOverride' | 'setGithubProjectSortOverride'>

/** GitHub's list as a tab wants it, with what was typed kept on top. */
function listGitHubTasks(model: TaskFilterModel, kind: GitHubTaskKind, state: TaskState): void {
  const typed =
    model.tasksView === 'board' ? '' : githubSearchFieldText(model.query, model.baseQuery)
  const query = `${taskBaseQuery(kind, state)} ${withoutTabQualifiers(typed)}`.trim()
  model.setGithubKind(kind)
  model.setTaskState(state)
  model.setQuery(query)
  model.setAppliedQuery(query)
}

export function selectTasksTab(model: TaskFilterModel, tab: TasksTab): void {
  if (tab === model.tasksView) {
    return
  }
  model.setTasksView(tab)
  model.setProvider('github')
  model.setGithubMode('items')
  listGitHubTasks(model, tab === 'prs' ? 'prs' : 'issues', 'open')
}

export function selectTaskState(model: TaskFilterModel, state: TaskState): void {
  listGitHubTasks(model, model.githubKind, state)
}

type GitHubSearchModel = Pick<
  TaskFilterModel,
  'githubKind' | 'query' | 'setAppliedQuery' | 'setGithubKind' | 'setTasksView' | 'tasksView'
>

/** Applies the typed search; on Issues, a filter only pull requests match moves to their tab. */
export function applyGitHubTaskSearch(model: GitHubSearchModel): void {
  const applied = scopeGitHubTaskSearch(model.query, model.githubKind)
  if (
    model.tasksView === 'issues' &&
    !hasExplicitTaskScope(model.query) &&
    parseTaskQuery(applied).scope === 'pr'
  ) {
    model.setTasksView('prs')
    model.setGithubKind('prs')
  }
  model.setAppliedQuery(applied)
}

export type TaskBoard = 'github' | 'linear'

export function openTaskBoard(model: TaskFilterModel, board: TaskBoard): void {
  const query = board === 'linear' ? (model.taskResumeRef.current.linearQuery ?? '') : ''
  model.setTasksView('board')
  model.setProvider(board)
  model.setGithubMode(board === 'github' ? 'project' : 'items')
  model.setItems([])
  model.setQuery(query)
  model.setAppliedQuery(query.trim())
}

/** Turns a source on or off; the last one on stays. */
export function toggleTaskSource(model: TaskFilterModel, source: TaskProvider): void {
  const { connectedSources, hiddenSources, setHiddenSources, shownSources } = model
  const shown = shownSources.includes(source)
    ? shownSources.filter((candidate) => candidate !== source)
    : [...shownSources, source]
  if (shown.length > 0) {
    setHiddenSources([
      // One hidden while it isn't connected stays so for when it is.
      ...(hiddenSources ?? []).filter((hidden) => !connectedSources.includes(hidden)),
      ...connectedSources.filter((candidate) => !shown.includes(candidate))
    ])
  }
}

export function selectMobileTasksGitLabInboxSource(
  model: TaskFilterModel,
  repoId: string | null
): void {
  if (model.selectedGitLabTodoRepoId !== repoId) {
    model.setSelectedGitLabTodoRepoId(repoId)
  }
}

export function selectMobileTasksLinearFilter(model: TaskFilterModel, filter: LinearFilter) {
  model.setLinearFilter(filter)
  model.setQuery('')
  model.setAppliedQuery('')
  model.persistTaskResumeState({ linearPreset: filter, linearQuery: '' })
}

export function selectMobileTasksLinearWorkspace(model: TaskFilterModel, workspaceId: string) {
  const { client, hostCapabilities, hostId, linearAccountBindingRef, loadLinearContext, setError } =
    model
  model.setSelectedLinearWorkspaceId(workspaceId)
  if (!client) {
    return
  }
  // Opening this picker again rebinds the account; this pick keeps the one it was made under.
  const binding = linearAccountBindingRef.current
  const { earlier, isCurrent, finish } = model.beginLinearWorkspaceSwitch()
  void (async () => {
    try {
      // Sent one at a time, or the host could save an earlier pick last.
      await earlier
      if (!isCurrent()) {
        return
      }
      const target = await trackerAccountWriteClient({ current: binding }, client, {
        pairedHostId: hostId,
        hostCapabilities
      })
      if (!isCurrent()) {
        return
      }
      const reply = await linearWorkspaceSelect.request(target, { workspaceId })
      if (!isCurrent()) {
        return
      }
      if (linearWorkspaceSelect.interpret(reply).accepted) {
        model.keepLinearWorkspace(workspaceId)
      }
      finish()
      await loadLinearContext()
    } catch (err) {
      if (!isCurrent()) {
        return
      }
      // A picker opened again since has its own account, so it stays open.
      if (
        err instanceof TrackerAccountDestinationError &&
        err.requiresReopen &&
        linearAccountBindingRef.current === binding
      ) {
        linearAccountBindingRef.current = null
        model.setShowFilterSheet(false)
      }
      // Show the workspace the desktop kept, not the one picked here.
      finish()
      void loadLinearContext().catch(() => {})
      setError(
        err instanceof Error
          ? err.message
          : translate('tasks.filterPickers.switchWorkspaceFailed', 'Failed to switch workspace')
      )
    } finally {
      finish()
    }
  })()
}

export function selectMobileTasksJiraSite(model: TaskFilterModel, siteId: string): void {
  model.setJiraConnection((current) => ({ ...current, selection: siteId, sitePicked: true }))
}

function reposNarrowed(model: TaskFilterModel): boolean {
  return model.effectiveRepoIds.size > 0 && model.effectiveRepoIds.size < model.hostedRepos.length
}

const linearTeamsNarrowed = ({ linearTeams, selectedLinearTeamIds }: TaskFilterModel): boolean =>
  selectedLinearTeamIds.size > 0 && selectedLinearTeamIds.size < linearTeams.length

// One site is no narrowing even though its id is the selection.
const jiraSiteNarrowed = ({ jiraConnection }: TaskFilterModel): boolean =>
  jiraConnection.sites.length > 1 &&
  Boolean(jiraConnection.selection) &&
  jiraConnection.selection !== 'all'

/** How many filters differ from their defaults; the bar's filter button shows it. */
export function mobileTasksFilterCount(model: TaskFilterModel & BoardSort): number {
  const { provider, shownSources, tasksView } = model
  const count = (...flags: boolean[]) => flags.filter(Boolean).length
  if (tasksView === 'board') {
    return provider === 'github'
      ? // Hidden fields are a display choice, like Linear's Show on rows, not a filter.
        count(model.githubProjectSortOverride !== null)
      : count(
          linearTeamsNarrowed(model),
          model.linearFilter !== 'all',
          model.linearGroupBy !== 'status',
          model.linearOrderBy !== 'priority'
        )
  }
  const lists = tasksView !== 'for-you'
  return count(
    shownSources.length < model.connectedSources.length,
    reposNarrowed(model),
    lists && model.taskState !== 'open',
    lists && model.taskSort !== 'updated',
    tasksView === 'issues' && shownSources.includes('linear') && linearTeamsNarrowed(model),
    tasksView !== 'prs' && shownSources.includes('jira') && jiraSiteNarrowed(model),
    !lists && shownSources.includes('gitlab') && model.selectedGitLabTodoRepoId !== null
  )
}

function showAllLinearTeams(model: TaskFilterModel): void {
  const allTeams = new Set(model.linearTeams.map((team) => team.id))
  model.setSelectedLinearTeamIds(allTeams)
  model.persistLinearTeamSelection(allTeams, model.linearTeams)
}

export function resetMobileTasksFilters(model: TaskFilterModel & BoardSort): void {
  if (model.tasksView === 'board') {
    if (model.provider === 'github') {
      model.setGithubProjectSortOverride(null)
      return
    }
    showAllLinearTeams(model)
    if (model.linearFilter !== 'all') {
      selectMobileTasksLinearFilter(model, 'all')
    }
    model.setLinearGroupBy('status')
    model.setLinearOrderBy('priority')
    return
  }
  model.setHiddenSources([])
  if (reposNarrowed(model)) {
    const all = new Set<string>()
    model.setSelectedRepoIds(all)
    model.persistRepoSelection(all, model.hostedRepos)
  }
  if (model.taskState !== 'open') {
    selectTaskState(model, 'open')
  }
  model.setTaskSort('updated')
  if (linearTeamsNarrowed(model)) {
    showAllLinearTeams(model)
  }
  if (jiraSiteNarrowed(model)) {
    selectMobileTasksJiraSite(model, 'all')
  }
  model.setSelectedGitLabTodoRepoId(null)
}
