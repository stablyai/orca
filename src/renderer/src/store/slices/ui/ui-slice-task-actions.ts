import { nextGitHubItemOpenAct } from '@/lib/work-items/github/github-item-open-act'
import { taskPageShownSource } from '@/lib/work-items/task-page-shown-source'
import { isMainWindow } from '@/lib/workspace/ownership/window-ownership-client'
import { routeAppViewToMainWindow } from '@/lib/workspace/ownership/route-app-view-to-main-window'
import type { UISlice } from './ui-slice-contract'
import { findPrevLiveNonTaskStackHistoryIndex } from './workspace-navigation-history'
import { hasFeatureInteraction } from '../../../../../shared/feature-education/interactions/feature-interactions'
import {
  CROSS_REPO_DISPLAY_LIMIT,
  getTaskPagePerRepoLimit,
  PER_REPO_FETCH_LIMIT
} from '../../../../../shared/work-items/work-item-pagination'
import {
  getInitialTaskRepoSelection,
  getTaskEligibleRepos
} from '../../../../../shared/work-items/task-repo-selection'
import { stripRepoQualifiers } from '../../../../../shared/work-items/task-query'
import { getTaskPageRepoSourceContext } from '@/lib/work-items/task-repo-source-context'
import { getGitHubLandingQuery } from '../../../../../shared/work-items/task-github-search'
import { resolveVisibleTaskProvider } from '../../../../../shared/work-items/task-providers'
import type { AppState, AppStoreGet, AppStoreSet } from '../../types'
import type { TaskSourceContext } from '#shared/work-items/task-source-context'
import {
  defaultScopeSource,
  rowLessSourceTarget
} from '@/runtime/hosts/selection/default-creation-host'
import { runtimeHostStatusEntry } from '../runtime-status/views/runtime-host-status-entry'
import {
  hostListsLinearIssuesByTeam,
  linearListExtent,
  linearTeamIdsForHost,
  storedLinearTeamSelection
} from '../linear/linear-team-choice'

const LINEAR_TASK_PREFETCH_LIMIT = 36

function prefetchLinearIssueList(state: AppState, sourceContext: TaskSourceContext | null): void {
  // Why: TaskPage no longer exposes Linear preset filters; keep prefetch aligned with the default unsearched issue list.
  const allTeamsList = { kind: 'list', filter: 'all' } as const
  const tickedTeamIds = linearTeamIdsForHost(
    state.getCachedLinearTeams(undefined, { sourceContext }) ?? [],
    new Set(storedLinearTeamSelection(state.settings?.defaultLinearTeamSelection))
  )
  const extent = tickedTeamIds
    ? linearListExtent(LINEAR_TASK_PREFETCH_LIMIT, (limit) => {
        const cached = state.getCachedLinearIssues({ ...allTeamsList, limit }, { sourceContext })
        return Array.isArray(cached) ? null : cached
      })
    : null
  const target = rowLessSourceTarget(sourceContext ?? defaultScopeSource(state.settings))
  const hostStatus =
    target.kind === 'environment'
      ? runtimeHostStatusEntry(state.runtimeStatusByEnvironmentId, target.environmentId)
      : undefined
  const teamIds =
    extent === 'truncated' && hostListsLinearIssuesByTeam(target, hostStatus)
      ? tickedTeamIds
      : undefined
  const limit = typeof extent === 'number' ? extent : LINEAR_TASK_PREFETCH_LIMIT
  state.prefetchLinearIssues({ ...allTeamsList, limit, teamIds }, { sourceContext })
}

export function createUiTaskActions(set: AppStoreSet, get: AppStoreGet): Partial<UISlice> {
  return {
    activeView: 'terminal',
    previousViewBeforeTasks: 'terminal',
    previousViewBeforeSettings: 'terminal',
    previousViewBeforeActivity: 'terminal',
    previousViewBeforeAutomations: 'terminal',
    previousViewBeforeSpace: 'terminal',
    previousViewBeforeSkills: 'terminal',
    pendingSkillShareId: null,
    pendingSkillsSharedView: false,
    previousViewBeforeMobile: 'terminal',
    previousViewBeforePlugins: 'terminal',
    previousViewBeforeArtifacts: 'terminal',
    setActiveView: (view) => set({ activeView: view }),
    taskPageData: {},
    taskResumeState: undefined,
    taskListPosition: null,
    taskOpenAct: { nonce: 0, source: 'github' },
    consumedTaskOpenActNonce: 0,
    recordTaskOpenAct: (requested) =>
      set((state) => {
        const source = taskPageShownSource(state, requested)
        const nonce = state.taskOpenAct.nonce + 1
        // A re-entry into the source the mounted page already shows runs no list pass, so a later
        // background pass must not take it as the user's act. An unspent entry is kept for
        // the pass it still waits for.
        const runsNoPass =
          state.activeView === 'tasks' &&
          state.consumedTaskOpenActNonce >= state.taskOpenAct.nonce &&
          taskPageShownSource(state, state.taskPageData.taskSource) === source
        return {
          taskOpenAct: { nonce, source },
          ...(runsNoPass ? { consumedTaskOpenActNonce: nonce } : {})
        }
      }),
    consumeTaskOpenAct: (source, shownProviders) => {
      const { taskOpenAct, consumedTaskOpenActNonce } = get()
      // A stale preflight may record a source the page then hides.
      const entered = shownProviders
        ? resolveVisibleTaskProvider(taskOpenAct.source, shownProviders)
        : taskOpenAct.source
      if (
        taskOpenAct.nonce <= consumedTaskOpenActNonce ||
        (source !== undefined && source !== entered)
      ) {
        return null
      }
      set({ consumedTaskOpenActNonce: taskOpenAct.nonce })
      return entered
    },
    taskRepoPickNonce: 0,
    recordTaskRepoPick: () => set((state) => ({ taskRepoPickNonce: state.taskRepoPickNonce + 1 })),
    githubTaskDrawerWorkItem: null,
    consumedGitHubOpenAct: 0,
    consumeGitHubOpenAct: (act) => {
      if (act <= get().consumedGitHubOpenAct) {
        return false
      }
      set({ consumedGitHubOpenAct: act })
      return true
    },
    openTaskPage: (requested = {}, options = {}) => {
      if (!isMainWindow()) {
        routeAppViewToMainWindow({ view: 'tasks', taskTarget: requested })
        return
      }
      // Every open of a GitHub item is the user's act, even of the item already shown.
      const data = requested.openGitHubWorkItem
        ? {
            ...requested,
            openGitHubOpenAct: nextGitHubItemOpenAct(requested.openGitHubWorkItem)
          }
        : requested
      if (options.recordTasksInteraction !== false) {
        const wasTasksPreviouslyInteracted = hasFeatureInteraction(
          get().featureInteractions,
          'tasks'
        )
        set((state) => ({
          contextualTourNavigationInteractionSnapshot: {
            ...state.contextualTourNavigationInteractionSnapshot,
            tasks: wasTasksPreviouslyInteracted
          }
        }))
        get().recordFeatureInteraction?.('tasks')
      }
      if (data.openGitHubWorkItem) {
        get().recordFeatureInteraction?.('github-tasks')
      }
      if (data.openGitLabWorkItem) {
        get().recordFeatureInteraction?.('gitlab-tasks')
      }
      if (data.openLinearIssue) {
        get().recordFeatureInteraction?.('linear-tasks')
      }
      if (data.openJiraIssue) {
        get().recordFeatureInteraction?.('jira-tasks')
      }
      // Why: record a Tasks visit in shared back/forward history; all task-source variants collapse to one deduped 'tasks' entry.
      const detailEntry = data.openGitHubWorkItem
        ? ({
            kind: 'task-detail',
            source: 'github',
            workItem: data.openGitHubWorkItem,
            sourceContext: data.openGitHubSourceContext,
            initialTab: data.openGitHubInitialTab
          } as const)
        : data.openGitLabWorkItem
          ? ({
              kind: 'task-detail',
              source: 'gitlab',
              workItem: data.openGitLabWorkItem,
              sourceContext: data.openGitLabSourceContext
            } as const)
          : data.openLinearIssue
            ? ({
                kind: 'task-detail',
                source: 'linear',
                issue: data.openLinearIssue,
                sourceContext: data.openLinearSourceContext
              } as const)
            : data.openJiraIssue
              ? ({
                  kind: 'task-detail',
                  source: 'jira',
                  issue: data.openJiraIssue,
                  sourceContext: data.openJiraSourceContext
                } as const)
              : null
      const currentEntry = get().worktreeNavHistory[get().worktreeNavHistoryIndex]
      const currentIsTaskStack =
        currentEntry === 'tasks' ||
        (typeof currentEntry === 'object' && currentEntry.kind === 'task-detail')
      if (!detailEntry || !currentIsTaskStack) {
        get().recordViewVisit('tasks')
      }
      if (detailEntry) {
        get().recordViewVisit(detailEntry)
      }
      // Recorded before the view changes, so it can tell a re-entry into the mounted page.
      if (options.inPage !== true) {
        get().recordTaskOpenAct(data.taskSource)
      }
      set((state) => ({
        activeView: 'tasks',
        previousViewBeforeTasks:
          state.activeView === 'tasks' ? state.previousViewBeforeTasks : state.activeView,
        taskPageData: data
      }))
      // Warm work-item SWR cache during first render so the page effect joins it (~300–800ms saved).
      const state = get()
      const resolvedSource = taskPageShownSource(state, data.taskSource)
      const resolvedMode = state.taskResumeState?.githubMode ?? 'items'
      if (resolvedSource === 'github' && resolvedMode === 'items') {
        const eligibleRepos = getTaskEligibleRepos(state.repos)
        const selection = getInitialTaskRepoSelection(
          eligibleRepos,
          data.preselectedRepoId,
          state.settings?.defaultRepoSelection
        )
        const selectedRepos = eligibleRepos.filter((repo) => selection.has(repo.id))
        const query = stripRepoQualifiers(
          getGitHubLandingQuery(state.taskResumeState, state.settings?.defaultTaskViewPreset)
        )
        const limit = getTaskPagePerRepoLimit(
          selectedRepos.length,
          PER_REPO_FETCH_LIMIT,
          CROSS_REPO_DISPLAY_LIMIT
        )
        const requests = selectedRepos.map((repo) => ({
          repo,
          sourceContext: getTaskPageRepoSourceContext(repo, 'github')
        }))
        // Why: the page force-probes every repo when any has cached rows, so a plain prefetch would only delay that probe.
        const pageProbesCache = requests.some(
          ({ repo, sourceContext }) =>
            state.getCachedWorkItems(repo.id, limit, query, repo.path, sourceContext) !== null
        )
        if (!pageProbesCache) {
          for (const { repo, sourceContext } of requests) {
            state.prefetchWorkItems(repo.id, repo.path, limit, query, {
              sourceContext,
              wakeWslDistro: selectedRepos.length === 1
            })
          }
        }
      }
      if (resolvedSource === 'linear' && typeof state.prefetchLinearIssues === 'function') {
        const resume = state.taskResumeState
        const query = (resume?.linearQuery ?? '').trim()
        const sourceContext =
          data.openLinearSourceContext?.provider === 'linear' ? data.openLinearSourceContext : null
        if (query) {
          state.prefetchLinearIssues(
            { kind: 'search', query, limit: LINEAR_TASK_PREFETCH_LIMIT },
            { sourceContext }
          )
        } else {
          prefetchLinearIssueList(state, sourceContext)
        }
      }
    },
    setTaskResumeState: (updates) =>
      set((s) => {
        const next = { ...s.taskResumeState, ...updates }
        window.api.ui.set({ taskResumeState: next }).catch(console.error)
        return { taskResumeState: next }
      }),
    setTaskListPosition: (taskListPosition) => set({ taskListPosition }),
    setGithubTaskDrawerWorkItem: (item) => set({ githubTaskDrawerWorkItem: item }),
    closeTaskPage: () =>
      set((state) => {
        // Leaving Tasks must rewind its parked history entry or Back/Forward does nothing; retain index zero if alone.
        const currentEntry = state.worktreeNavHistory[state.worktreeNavHistoryIndex]
        let nextHistoryIndex = state.worktreeNavHistoryIndex
        if (
          currentEntry === 'tasks' ||
          (typeof currentEntry === 'object' && currentEntry.kind === 'task-detail')
        ) {
          const prev = findPrevLiveNonTaskStackHistoryIndex(state)
          if (prev !== null) {
            nextHistoryIndex = prev
          } else if (typeof currentEntry === 'object' && state.worktreeNavHistory[0] === 'tasks') {
            nextHistoryIndex = 0
          }
        }
        return {
          activeView: state.previousViewBeforeTasks,
          taskPageData: {},
          githubTaskDrawerWorkItem: null,
          worktreeNavHistoryIndex: nextHistoryIndex
        }
      })
  }
}
