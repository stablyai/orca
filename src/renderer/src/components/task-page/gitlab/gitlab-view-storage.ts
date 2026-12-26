import type { GitLabMRInvolvement } from '#shared/gitlab/gitlab-types'
import { isPlainRecord } from '#shared/validation/plain-record'
import type { GitLabIssueFilter, GitLabTaskFilter } from '../task-page-localized-options'

// Keep per-device view preferences local; older hosts’ strict ui.set schemas can discard all taskResumeState when an unknown field appears.
const STORAGE_KEY = 'orca.task-page.gitlab-view'

// UTF-16 units of at most 3 UTF-8 bytes each, so a query never exceeds main's 2048-byte cap, which drops it.
export const GITLAB_SEARCH_MAX_LENGTH = 512

export type GitLabTaskView = 'issues' | 'mrs' | 'todos'

export type GitLabTaskViewState = {
  view: GitLabTaskView
  issueFilter: GitLabIssueFilter
  mrFilter: GitLabTaskFilter
  mrInvolvement: GitLabMRInvolvement | null
  search: string
}

const GITLAB_TASK_VIEWS: readonly GitLabTaskView[] = ['issues', 'mrs', 'todos']
const GITLAB_ISSUE_FILTERS: readonly GitLabIssueFilter[] = ['opened', 'assigned-to-me']
const GITLAB_MR_FILTERS: readonly GitLabTaskFilter[] = ['opened', 'merged', 'closed', 'all']
const GITLAB_MR_INVOLVEMENTS: readonly GitLabMRInvolvement[] = ['authored', 'reviewing']

function isMember<T extends string>(catalog: readonly T[], value: unknown): value is T {
  return typeof value === 'string' && catalog.some((entry) => entry === value)
}

export function defaultGitLabTaskViewState(): GitLabTaskViewState {
  return {
    view: 'mrs',
    issueFilter: 'opened',
    mrFilter: 'opened',
    mrInvolvement: null,
    search: ''
  }
}

export function isDefaultGitLabTaskViewState(state: GitLabTaskViewState): boolean {
  return (
    state.view === 'mrs' &&
    state.issueFilter === 'opened' &&
    state.mrFilter === 'opened' &&
    state.mrInvolvement === null &&
    state.search === ''
  )
}

export function normalizeGitLabTaskViewState(value: unknown): GitLabTaskViewState | undefined {
  if (!isPlainRecord(value)) {
    return undefined
  }
  const next = defaultGitLabTaskViewState()
  if (isMember(GITLAB_TASK_VIEWS, value.view)) {
    next.view = value.view
  }
  if (isMember(GITLAB_ISSUE_FILTERS, value.issueFilter)) {
    next.issueFilter = value.issueFilter
  }
  if (isMember(GITLAB_MR_FILTERS, value.mrFilter)) {
    next.mrFilter = value.mrFilter
  }
  if (isMember(GITLAB_MR_INVOLVEMENTS, value.mrInvolvement)) {
    next.mrInvolvement = value.mrInvolvement
  }
  if (typeof value.search === 'string') {
    next.search = value.search.trim().slice(0, GITLAB_SEARCH_MAX_LENGTH)
  }
  return isDefaultGitLabTaskViewState(next) ? undefined : next
}

export function resolveGitLabTaskViewState(value: unknown): GitLabTaskViewState {
  return normalizeGitLabTaskViewState(value) ?? defaultGitLabTaskViewState()
}

export function loadGitLabTaskView(): GitLabTaskViewState {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    const parsed: unknown = raw ? JSON.parse(raw) : undefined
    return resolveGitLabTaskViewState(parsed)
  } catch {
    return defaultGitLabTaskViewState()
  }
}

export function saveGitLabTaskView(view: GitLabTaskViewState): void {
  try {
    // Remove all-default state so today’s defaults cannot override future default changes.
    const normalized = normalizeGitLabTaskViewState(view)
    if (!normalized) {
      localStorage.removeItem(STORAGE_KEY)
      return
    }
    localStorage.setItem(STORAGE_KEY, JSON.stringify(normalized))
  } catch {
    // The live view stays usable when browser storage is unavailable or full.
  }
}
