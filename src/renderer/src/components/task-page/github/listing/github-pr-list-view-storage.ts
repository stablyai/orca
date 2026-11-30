import {
  GITHUB_PR_LANES,
  type GitHubPRLane
} from '../../../../../../shared/github/pull-requests/lanes/pull-request-lane'

export const GITHUB_PR_GROUP_BY_OPTIONS = ['none', 'lane'] as const
export type GitHubPRGroupBy = (typeof GITHUB_PR_GROUP_BY_OPTIONS)[number]

export type GitHubPRListView = {
  groupBy: GitHubPRGroupBy
  collapsedLanes: GitHubPRLane[]
}

// Per-device layout like the Linear issue view; hosts never see it.
const STORAGE_KEY = 'orca.github.pr-list-view.v1'

export function isGitHubPRGroupBy(value: unknown): value is GitHubPRGroupBy {
  return GITHUB_PR_GROUP_BY_OPTIONS.some((option) => option === value)
}

function readGitHubPRListView(value: unknown): GitHubPRListView {
  if (typeof value !== 'object' || value === null) {
    return { groupBy: 'none', collapsedLanes: [] }
  }
  const groupBy = 'groupBy' in value && isGitHubPRGroupBy(value.groupBy) ? value.groupBy : 'none'
  const collapsed: unknown = 'collapsedLanes' in value ? value.collapsedLanes : undefined
  return {
    groupBy,
    collapsedLanes: Array.isArray(collapsed)
      ? GITHUB_PR_LANES.filter((lane) => collapsed.includes(lane))
      : []
  }
}

export function loadGitHubPRListView(): GitHubPRListView {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    return readGitHubPRListView(raw ? JSON.parse(raw) : undefined)
  } catch {
    return readGitHubPRListView(undefined)
  }
}

export function saveGitHubPRListView(view: GitHubPRListView): void {
  try {
    // Drop all-default state so a later default change still reaches this device.
    if (view.groupBy === 'none' && view.collapsedLanes.length === 0) {
      localStorage.removeItem(STORAGE_KEY)
      return
    }
    localStorage.setItem(STORAGE_KEY, JSON.stringify(readGitHubPRListView(view)))
  } catch {
    // The live view stays usable when browser storage is unavailable or full.
  }
}
