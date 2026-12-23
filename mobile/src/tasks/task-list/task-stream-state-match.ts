import {
  githubWorkItemTargetKey,
  resolveGitHubWorkItemTarget
} from '../../../../src/shared/github/work-items/work-item-target'
import { parseTaskQuery } from '../../../../src/shared/work-items/task-query'
import type { TaskProvider } from '../../../../src/shared/work-items/task-providers'
import { sameGitHubTask } from '../item-detail/github-task-identity'
import type { TaskItem } from '../mobile-tasks-project-workspace-types'
import type { GitLabView } from '../mobile-tasks-view-state-types'
import {
  activeGitHubListRepoKey,
  hasOverlappingActiveRepos,
  isGitHubItemInActiveListRepos,
  type TaskListRepoScope
} from './task-stream-repo-match'

export type HostedTaskStateBucket = 'open' | 'closed' | 'merged'
type TaskItemStateBucket = HostedTaskStateBucket | 'locked'

export function githubQueryStateBucket(query: string): HostedTaskStateBucket | null {
  const trimmed = query.trim()
  if (!trimmed) {
    // Empty GitHub queries default to recent open work items (listRecentWorkItems).
    return 'open'
  }
  const state = parseTaskQuery(trimmed).state
  return state === 'open' || state === 'closed' || state === 'merged' ? state : null
}

export function taskItemProvider(item: TaskItem): TaskProvider {
  return item.provider === 'gitlabTodo' ? 'gitlab' : item.provider
}

export function taskItemStateBucket(item: TaskItem): TaskItemStateBucket | null {
  if (item.provider === 'github' || item.provider === 'gitlab') {
    const state = item.source.state.toLowerCase()
    if (state === 'closed') {
      return 'closed'
    }
    if (state === 'merged') {
      return 'merged'
    }
    if (item.provider === 'gitlab' && state === 'locked') {
      return 'locked'
    }
    return 'open'
  }
  if (item.provider === 'gitea') {
    return item.source.state
  }
  if (item.provider === 'gitlabTodo') {
    return 'open'
  }
  return null
}

export function matchesStreamProvider(
  queryKey: readonly unknown[],
  provider?: TaskProvider,
  gitlabView?: GitLabView
): boolean {
  if (!provider && !gitlabView) {
    return true
  }
  const params = queryKey[4]
  if (typeof params !== 'object' || params === null) {
    return false
  }
  if (provider && (!('provider' in params) || params.provider !== provider)) {
    return false
  }
  if (gitlabView && (!('view' in params) || params.view !== gitlabView)) {
    return false
  }
  return true
}

function queryStateBucket(queryKey: readonly unknown[]): HostedTaskStateBucket | null {
  const params = queryKey[4]
  if (typeof params !== 'object' || params === null) {
    return null
  }
  const provider = 'provider' in params ? params.provider : undefined
  if (provider === 'github') {
    const query = 'query' in params && typeof params.query === 'string' ? params.query : ''
    return githubQueryStateBucket(query)
  }
  if (provider === 'gitlab') {
    const view = 'view' in params ? params.view : undefined
    if (view === 'todos') {
      return 'open'
    }
    const filter = 'filter' in params ? params.filter : undefined
    if (filter === 'opened') {
      return 'open'
    }
    if (filter === 'closed' || filter === 'merged') {
      return filter
    }
    return null
  }
  if (provider === 'gitea') {
    // Every other Gitea filter lists open items.
    return 'filter' in params && params.filter === 'closed' ? 'closed' : 'open'
  }
  return null
}

export function queryMatchesRemovedState(
  queryKey: readonly unknown[],
  leftBucket: TaskItemStateBucket | null
): boolean {
  return leftBucket === null || queryStateBucket(queryKey) === leftBucket
}

export function shouldDropLeftFromGitHubQuery(query: string, left: TaskItem): boolean {
  const leftBucket = taskItemStateBucket(left)
  return leftBucket === null || githubQueryStateBucket(query) === leftBucket
}

export type TaskListIdentity = {
  listsGitHub: boolean
  provider: TaskProvider
  githubKind: 'issues' | 'prs' | 'all'
  githubMode: 'items' | 'project'
  appliedQuery: string
  savedRepoKey: string
  activeRepoKey?: string
}

export function buildTaskListIdentity(
  source: Omit<TaskListIdentity, 'savedRepoKey' | 'activeRepoKey'>,
  savedRepoKey: string,
  activeRepoKey?: string
): TaskListIdentity {
  return {
    listsGitHub: source.listsGitHub,
    provider: source.provider,
    githubKind: source.githubKind,
    githubMode: source.githubMode,
    appliedQuery: source.appliedQuery,
    savedRepoKey,
    ...(activeRepoKey !== undefined ? { activeRepoKey } : {})
  }
}

export { activeGitHubListRepoKey }

export type TaskListRefreshTarget = TaskListIdentity &
  TaskListRepoScope & { items: readonly TaskItem[] }

export type PostMutationRefreshPlan =
  | { kind: 'reload'; silent: boolean; keepPages: boolean; left?: TaskItem }
  | { kind: 'streams-only' }

export function planPostMutationListRefresh(args: {
  captured: TaskListIdentity
  current: TaskListRefreshTarget
  sameLoader: boolean
  shownNow: boolean
  isLoading: boolean
  left?: TaskItem
  mutatedProvider?: TaskProvider
  mutatedItem?: TaskItem
}): PostMutationRefreshPlan {
  const { captured, current, sameLoader, shownNow, isLoading, left, mutatedProvider, mutatedItem } =
    args
  const sameScope =
    current.provider !== 'github' ||
    current.activeRepoKey === undefined ||
    captured.activeRepoKey === undefined ||
    current.activeRepoKey === captured.activeRepoKey
  const sameList =
    sameScope &&
    (sameLoader ||
      (current.listsGitHub === captured.listsGitHub &&
        current.provider === captured.provider &&
        current.githubKind === captured.githubKind &&
        current.githubMode === captured.githubMode &&
        current.appliedQuery === captured.appliedQuery &&
        current.savedRepoKey === captured.savedRepoKey))
  if (sameList) {
    const keepCurrent = !current.listsGitHub || shownNow
    const leftForList =
      left &&
      (!current.listsGitHub ||
        current.provider !== 'github' ||
        shouldDropLeftFromGitHubQuery(current.appliedQuery, left))
        ? left
        : undefined
    return { kind: 'reload', silent: keepCurrent, keepPages: keepCurrent, left: leftForList }
  }
  if (!shouldRefreshSwitchedGitHubList(current, captured, left ?? mutatedItem, mutatedProvider)) {
    return { kind: 'streams-only' }
  }
  const alreadyReflectsState =
    shownNow &&
    !isLoading &&
    left?.provider === 'github' &&
    current.items.some(
      (candidate) => sameGitHubWorkItem(candidate, left) && !matchesRemovedTask(candidate, left)
    )
  if (alreadyReflectsState) {
    return { kind: 'streams-only' }
  }
  // Never pass keepPages across filters: an unloaded target still holds the prior filter's rows/pages.
  return { kind: 'reload', silent: shownNow, keepPages: false }
}

function shouldRefreshSwitchedGitHubList(
  current: TaskListRefreshTarget,
  captured: TaskListIdentity,
  mutatedItem: TaskItem | undefined,
  mutatedProvider: TaskProvider | undefined
): boolean {
  if (!current.listsGitHub || current.provider !== 'github' || current.githubMode !== 'items') {
    return false
  }
  const targetProvider =
    mutatedProvider ?? (mutatedItem ? taskItemProvider(mutatedItem) : undefined)
  if (targetProvider !== 'github') {
    return false
  }
  if (mutatedItem?.provider === 'github') {
    const matchesKind =
      (mutatedItem.source.type === 'issue' && current.githubKind !== 'prs') ||
      (mutatedItem.source.type === 'pr' && current.githubKind !== 'issues')
    if (!matchesKind) {
      return false
    }
    return isGitHubItemInActiveListRepos(mutatedItem.source, current)
  }
  if (captured.listsGitHub && captured.provider === 'github' && captured.githubMode === 'items') {
    return (
      captured.githubKind === current.githubKind &&
      hasOverlappingActiveRepos(captured.savedRepoKey, current.savedRepoKey, current.repos)
    )
  }
  return true
}

function sameGitHubWorkItem(
  candidate: TaskItem,
  item: Extract<TaskItem, { provider: 'github' }>
): boolean {
  if (candidate.provider !== 'github') {
    return false
  }
  const candidateTarget = resolveGitHubWorkItemTarget(candidate.source)
  const itemTarget = resolveGitHubWorkItemTarget(item.source)
  if (candidateTarget && itemTarget) {
    return githubWorkItemTargetKey(candidateTarget) === githubWorkItemTargetKey(itemTarget)
  }
  return candidate.key === item.key && sameGitHubTask(candidate, item)
}

export function matchesRemovedTask(candidate: TaskItem, removed: TaskItem): boolean {
  const leftBucket = taskItemStateBucket(removed)
  if (leftBucket !== null && taskItemStateBucket(candidate) !== leftBucket) {
    return false
  }
  if (removed.provider === 'github') {
    return sameGitHubWorkItem(candidate, removed)
  }
  if (candidate.key === removed.key) {
    return true
  }
  if (removed.provider === 'gitlab' && candidate.provider === 'gitlabTodo') {
    // A to-do links to its comment or the Pipelines tab, not always to the page itself.
    const target = candidate.source.targetUrl.replace(/(\/pipelines)?(#.*)?$/, '')
    return Boolean(removed.source.url) && target === removed.source.url
  }
  return false
}
