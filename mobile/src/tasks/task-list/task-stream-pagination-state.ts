import { GITHUB_WORK_ITEMS_BATCH_MAX } from '../../../../src/shared/github/work-items/work-item-types'
import { GITHUB_SEARCH_RESULT_WINDOW } from '../../../../src/shared/work-items/work-item-pagination'
import { translate } from '../../i18n/mobile-i18n'
import type { TaskItem } from '../mobile-tasks-project-workspace-types'
import type { GitHubRepoSources, RepoSummary } from '../mobile-tasks-provider-detail-types'
import type { GitHubStreamPagination, TaskListSnapshot } from '../screen-state/task-queries'
import { githubRowsPerRepo } from './github-task-order'
import type { GitHubItemsPageResult } from './github-work-item-list-fetch'

type GitHubTaskItem = Extract<TaskItem, { provider: 'github' }>
export type GitHubSnapshot = Extract<
  TaskListSnapshot,
  { github: NonNullable<TaskListSnapshot['github']> }
>

export type RepoPageOutcome = {
  repoId: string
  taskPage: number
  page: GitHubItemsPageResult
}

export type RepoFetchGroup<Target> = {
  repo: RepoSummary
  taskPage: number
  perRepoLimit: number
  entries: { target: Target; query: string }[]
}

export function groupRepoFetches<
  Target extends {
    stream: { query: string }
    perRepoLimit: number
    nextPageByRepo: Record<string, number>
  }
>(
  targets: readonly Target[],
  repoById: ReadonlyMap<string, RepoSummary>
): {
  groups: RepoFetchGroup<Target>[]
  missingRepoIdsByTarget: Map<Target, string[]>
} {
  const groupsByKey = new Map<string, RepoFetchGroup<Target>>()
  const missingRepoIdsByTarget = new Map<Target, string[]>()
  for (const target of targets) {
    for (const [repoId, taskPage] of Object.entries(target.nextPageByRepo)) {
      const repo = repoById.get(repoId)
      if (!repo) {
        const missing = missingRepoIdsByTarget.get(target) ?? []
        missing.push(repoId)
        missingRepoIdsByTarget.set(target, missing)
        continue
      }
      const key = `${repoId}\0${taskPage}\0${target.perRepoLimit}`
      const existing = groupsByKey.get(key)
      if (existing) {
        existing.entries.push({ target, query: target.stream.query })
      } else {
        groupsByKey.set(key, {
          repo,
          taskPage,
          perRepoLimit: target.perRepoLimit,
          entries: [{ target, query: target.stream.query }]
        })
      }
    }
  }
  const groups: RepoFetchGroup<Target>[] = []
  for (const group of groupsByKey.values()) {
    for (let offset = 0; offset < group.entries.length; offset += GITHUB_WORK_ITEMS_BATCH_MAX) {
      groups.push({
        repo: group.repo,
        taskPage: group.taskPage,
        perRepoLimit: group.perRepoLimit,
        entries: group.entries.slice(offset, offset + GITHUB_WORK_ITEMS_BATCH_MAX)
      })
    }
  }
  return { groups, missingRepoIdsByTarget }
}

export function maxReachableGitHubPages(perRepoLimit: number): number {
  const normalized = Math.max(1, Math.floor(perRepoLimit))
  return Math.max(1, Math.ceil(GITHUB_SEARCH_RESULT_WINDOW / normalized))
}

export function initialGitHubStreamPagination(
  items: readonly GitHubTaskItem[],
  repoCount: number
): GitHubStreamPagination {
  const perRepoLimit = githubRowsPerRepo(repoCount)
  const nextPageByRepo: Record<string, number> = {}
  if (repoCount <= 0 || maxReachableGitHubPages(perRepoLimit) <= 1) {
    return { perRepoLimit, nextPageByRepo }
  }
  const counts = new Map<string, number>()
  for (const item of items) {
    const repoId = item.source.repoId
    const next = (counts.get(repoId) ?? 0) + 1
    counts.set(repoId, next)
    if (next === perRepoLimit) {
      nextPageByRepo[repoId] = 1
    }
  }
  return { perRepoLimit, nextPageByRepo }
}

export function hasMoreGitHubStreamPages(pagination: GitHubStreamPagination | undefined): boolean {
  return pagination !== undefined && Object.keys(pagination.nextPageByRepo).length > 0
}

export function mergeGitHubStreamPageOutcomes(
  currentSnapshot: GitHubSnapshot,
  perRepoLimit: number,
  outcomes: readonly RepoPageOutcome[],
  missingRepoIds: readonly string[]
): {
  nextSnapshot: TaskListSnapshot | null
  anyAdded: boolean
  failedRepoIds: string[]
  retryableError: string
  windowUnreachablePage: number | null
} {
  const seenKeys = new Set(currentSnapshot.items.map((item) => item.key))
  let nextItems: GitHubTaskItem[] | null = null
  const nextPageByRepo: Record<string, number> = { ...currentSnapshot.pagination?.nextPageByRepo }
  const extraSources: Record<string, GitHubRepoSources> = {}
  const failedRepoIds: string[] = []
  let hasExtraSources = false
  let snapshotChanged = false
  let anyAdded = false
  let retryableError = ''
  let windowUnreachablePage: number | null = null

  for (const missingRepoId of missingRepoIds) {
    if (missingRepoId in nextPageByRepo) {
      delete nextPageByRepo[missingRepoId]
      snapshotChanged = true
    }
  }

  const maxPages = maxReachableGitHubPages(perRepoLimit)
  for (const { repoId, taskPage, page } of outcomes) {
    for (const [sourceRepoId, source] of Object.entries(page.sourcesByRepoId)) {
      if (!(sourceRepoId in currentSnapshot.github.sources)) {
        extraSources[sourceRepoId] = source
        hasExtraSources = true
        snapshotChanged = true
      }
    }
    for (const item of page.items) {
      if (!seenKeys.has(item.key)) {
        seenKeys.add(item.key)
        nextItems ??= [...currentSnapshot.items]
        nextItems.push(item)
        anyAdded = true
        snapshotChanged = true
      }
    }
    if (page.incompleteRepoIds.includes(repoId)) {
      nextPageByRepo[repoId] = taskPage
      failedRepoIds.push(repoId)
      retryableError ||=
        page.firstError ??
        translate(
          'tasks.pagination.loadPageFailed',
          'Page {{page}} could not be loaded from GitHub.',
          { page: taskPage + 1 }
        )
    } else if (page.failedRepoIds.includes(repoId)) {
      // Permanent non-incomplete failure (e.g. SSH remote skip): drop from further paging.
      if (repoId in nextPageByRepo) {
        delete nextPageByRepo[repoId]
        snapshotChanged = true
      }
    } else if (page.errorTypes.includes('validation_error')) {
      if (repoId in nextPageByRepo) {
        delete nextPageByRepo[repoId]
        snapshotChanged = true
      }
      windowUnreachablePage =
        windowUnreachablePage === null ? taskPage : Math.min(windowUnreachablePage, taskPage)
    } else {
      // Count raw page rows before dedup so shifted items from page 1 still allow reaching later pages.
      const rawRepoCount = page.items.filter((item) => item.source.repoId === repoId).length
      if (rawRepoCount >= perRepoLimit && taskPage + 1 < maxPages) {
        nextPageByRepo[repoId] = taskPage + 1
        snapshotChanged = true
      } else if (repoId in nextPageByRepo) {
        delete nextPageByRepo[repoId]
        snapshotChanged = true
      }
    }
  }

  const nextSnapshot: TaskListSnapshot | null = snapshotChanged
    ? {
        ...currentSnapshot,
        items: nextItems ?? currentSnapshot.items,
        github: hasExtraSources
          ? {
              ...currentSnapshot.github,
              sources: { ...currentSnapshot.github.sources, ...extraSources }
            }
          : currentSnapshot.github,
        pagination: { perRepoLimit, nextPageByRepo }
      }
    : null

  return { nextSnapshot, anyAdded, failedRepoIds, retryableError, windowUnreachablePage }
}
