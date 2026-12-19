import { useCallback, useEffect, useMemo, useState } from 'react'
import type { GitHubWorkItem } from '../../../../../../shared/github/work-items/work-item-types'
import type { GitHubTaskKind } from '../../../../../../shared/work-items/task-github-search'
import type { ParsedTaskQuery } from '../../../../../../shared/work-items/task-query'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import {
  GITHUB_PR_LANES,
  resolveGitHubPRLane,
  type GitHubPRLane
} from '../../../../../../shared/github/pull-requests/lanes/pull-request-lane'
import { getWorkItemRepo } from '@/lib/work-items/work-item-repo-row'
import { getTaskPageRepoSourceContext } from '@/lib/work-items/task-repo-source-context'
import { shouldSkipLocalViewerQualifiers } from '../mutations/useTaskPageGitHubWorkItemMutation'
import { isOnlyMeAuthor } from './task-page-pr-chips'
import {
  loadGitHubPRListView,
  saveGitHubPRListView,
  type GitHubPRGroupBy
} from './github-pr-list-view-storage'

export type TaskPageGitHubListRow =
  | { type: 'lane'; lane: GitHubPRLane; count: number; collapsed: boolean }
  | { type: 'item'; item: GitHubWorkItem }

export type GitHubPRLaneAssignment = { item: GitHubWorkItem; lane: GitHubPRLane }

// The author's lanes depend on checks; the others are settled by who the viewer is.
const CHECK_DEPENDENT_LANES: ReadonlySet<GitHubPRLane> = new Set([
  'needs_attention',
  'ready_to_merge',
  'waiting'
])

/** Lane headers in lane order, each followed by its rows unless the lane is collapsed; empty lanes are left out. */
export function buildTaskPageGitHubLaneRows(
  assignments: readonly GitHubPRLaneAssignment[],
  collapsedLanes: ReadonlySet<GitHubPRLane>
): TaskPageGitHubListRow[] {
  const byLane = new Map<GitHubPRLane, GitHubWorkItem[]>()
  for (const { item, lane } of assignments) {
    const items = byLane.get(lane)
    if (items) {
      items.push(item)
    } else {
      byLane.set(lane, [item])
    }
  }
  return GITHUB_PR_LANES.flatMap((lane): TaskPageGitHubListRow[] => {
    const items = byLane.get(lane)
    if (!items) {
      return []
    }
    const collapsed = collapsedLanes.has(lane)
    return [
      { type: 'lane', lane, count: items.length, collapsed },
      ...(collapsed ? [] : items.map((item) => ({ type: 'item' as const, item })))
    ]
  })
}

export function useTaskPageGitHubPRLanes(args: {
  items: GitHubWorkItem[]
  kind: GitHubTaskKind
  query: ParsedTaskQuery
  viewerLogin: string | null
  repos: readonly Repo[]
}) {
  const { items, kind, query, viewerLogin, repos } = args
  const [view, setView] = useState(loadGitHubPRListView)
  useEffect(() => saveGitHubPRListView(view), [view])
  const grouped = kind === 'prs' && view.groupBy === 'lane'
  const assignments = useMemo((): GitHubPRLaneAssignment[] | null => {
    if (!grouped) {
      return null
    }
    // GitHub resolves @me per host, so these queries prove the relation even where the local login does not apply.
    const authorsAreViewer = isOnlyMeAuthor(query)
    const reviewRequestedFromViewer = query.reviewRequested?.trim().toLowerCase() === '@me'
    return items.map((item) => {
      const repo = getWorkItemRepo(repos, item)
      const sourceContext = getTaskPageRepoSourceContext(repo, 'github')
      // A repo bound to its own GitHub account reads as that login, not the global `gh` one.
      const login = shouldSkipLocalViewerQualifiers(sourceContext)
        ? null
        : (repo?.ghAccount?.user ?? viewerLogin)
      return {
        item,
        lane: resolveGitHubPRLane(item, { login, authorsAreViewer, reviewRequestedFromViewer })
      }
    })
  }, [grouped, items, query, repos, viewerLogin])
  const collapsedLanes = useMemo(() => new Set(view.collapsedLanes), [view.collapsedLanes])
  const githubListRows = useMemo(
    (): TaskPageGitHubListRow[] =>
      assignments
        ? buildTaskPageGitHubLaneRows(assignments, collapsedLanes)
        : items.map((item) => ({ type: 'item', item })),
    [assignments, collapsedLanes, items]
  )
  // The eager check budget goes to the author's PRs first, so their lanes settle even while collapsed.
  const githubPRCheckPriorityItems = useMemo(
    () =>
      assignments
        ? [
            ...assignments.filter(({ lane }) => CHECK_DEPENDENT_LANES.has(lane)),
            ...assignments.filter(({ lane }) => !CHECK_DEPENDENT_LANES.has(lane))
          ].map(({ item }) => item)
        : items,
    [assignments, items]
  )
  const setGitHubPRGroupBy = useCallback((groupBy: GitHubPRGroupBy) => {
    setView((current) => ({ ...current, groupBy }))
  }, [])
  const toggleGitHubPRLane = useCallback((lane: GitHubPRLane) => {
    setView((current) => ({
      ...current,
      collapsedLanes: current.collapsedLanes.includes(lane)
        ? current.collapsedLanes.filter((entry) => entry !== lane)
        : [...current.collapsedLanes, lane]
    }))
  }, [])
  return {
    githubPRGroupBy: view.groupBy,
    setGitHubPRGroupBy,
    toggleGitHubPRLane,
    githubListRows,
    githubPRCheckPriorityItems
  }
}
