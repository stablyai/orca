import type { GitLabMRInvolvement } from '#shared/gitlab/gitlab-types'
import type { GitLabIssueFilter, GitLabTaskFilter } from '../task-page-localized-options'

export type GitLabTaskView = 'issues' | 'mrs' | 'todos'

type GitLabTaskViewState = {
  view: GitLabTaskView
  filter: GitLabTaskFilter | GitLabIssueFilter
  mrInvolvement: GitLabMRInvolvement | null
}

// Per-device view preference, so it stays out of task resume state (see task-resume-state-params.ts).
const STORAGE_KEY = 'orca.gitlab.task-view.v1'

const VIEWS: readonly GitLabTaskView[] = ['issues', 'mrs', 'todos']
const MR_FILTERS: readonly GitLabTaskFilter[] = ['opened', 'merged', 'closed', 'all']
const ISSUE_FILTERS: readonly GitLabIssueFilter[] = ['opened', 'assigned-to-me']
const MR_INVOLVEMENTS: readonly GitLabMRInvolvement[] = ['authored', 'reviewing']

const DEFAULT_GITLAB_TASK_VIEW_STATE: GitLabTaskViewState = {
  view: 'mrs',
  filter: 'opened',
  mrInvolvement: null
}

function isMember<T extends string>(catalog: readonly T[], value: unknown): value is T {
  return catalog.some((entry) => entry === value)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function resolveGitLabTaskViewState(raw: unknown): GitLabTaskViewState {
  if (!isRecord(raw)) {
    return DEFAULT_GITLAB_TASK_VIEW_STATE
  }
  const view = isMember(VIEWS, raw.view) ? raw.view : DEFAULT_GITLAB_TASK_VIEW_STATE.view
  // The state filter is shared by Issues and MRs, so a value only valid for the other view falls back; Todos keeps either.
  const filterCatalog: readonly (GitLabTaskFilter | GitLabIssueFilter)[] =
    view === 'issues'
      ? ISSUE_FILTERS
      : view === 'mrs'
        ? MR_FILTERS
        : [...MR_FILTERS, ...ISSUE_FILTERS]
  const filter = isMember(filterCatalog, raw.filter)
    ? raw.filter
    : DEFAULT_GITLAB_TASK_VIEW_STATE.filter
  const mrInvolvement = isMember(MR_INVOLVEMENTS, raw.mrInvolvement) ? raw.mrInvolvement : null
  return { view, filter, mrInvolvement }
}

function isDefaultState(state: GitLabTaskViewState): boolean {
  return (
    state.view === DEFAULT_GITLAB_TASK_VIEW_STATE.view &&
    state.filter === DEFAULT_GITLAB_TASK_VIEW_STATE.filter &&
    state.mrInvolvement === DEFAULT_GITLAB_TASK_VIEW_STATE.mrInvolvement
  )
}

export function loadGitLabTaskView(): GitLabTaskViewState {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    const parsed: unknown = raw ? JSON.parse(raw) : undefined
    return resolveGitLabTaskViewState(parsed)
  } catch {
    return DEFAULT_GITLAB_TASK_VIEW_STATE
  }
}

export function saveGitLabTaskView(state: GitLabTaskViewState): void {
  try {
    const resolved = resolveGitLabTaskViewState(state)
    // Drop all-default state so today's defaults cannot override future default changes.
    if (isDefaultState(resolved)) {
      localStorage.removeItem(STORAGE_KEY)
      return
    }
    localStorage.setItem(STORAGE_KEY, JSON.stringify(resolved))
  } catch {
    // The live view stays usable when browser storage is unavailable or full.
  }
}
