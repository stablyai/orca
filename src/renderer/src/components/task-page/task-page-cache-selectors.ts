import { shallow } from '@/store/shallow'
import { workItemsCacheKey } from '@/store/github/cache/cache-identity'
import { githubTaskBinding } from '@/lib/work-items/github/github-task-observation'
import type { ClassifiedError } from '#shared/errors/classified-error'
import type { Repo } from '../../../../shared/repository/repo-types'
import {
  canonicalExecutionHostId,
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { getTaskSourceCacheScope } from '#shared/work-items/task-source-context'
import type {
  CacheEntry,
  WorkItemsCacheError,
  WorkItemsCacheSources
} from '@/store/github/cache/cache-model'
import type { GitHubWorkItemsFailedRepo } from '@/store/github/github-slice-contract'
import type { GitHubWorkItem } from '../../../../shared/github/work-items/work-item-types'
import {
  taskPageWorkItemKey,
  taskPageWorkItemStatusSignature,
  taskPageWorkItemKeyOrderSignature,
  taskPageWorkItemPaginationBoundary
} from './task-page-work-item-signatures'

export type TaskPageRepoCacheInput = {
  id: string
  path: string
  displayName?: string
  executionHostId?: string | null
  connectionId?: string | null
  sourceCacheScope?: string | null
  candidateOwner?: string
}

/** A store row, so its cache key binds from the row exactly as the fetch that wrote it did. */
export type TaskPageRepoCacheRowInput = Repo &
  Pick<TaskPageRepoCacheInput, 'sourceCacheScope' | 'candidateOwner'>

export type TaskPageRepoSourceState = {
  repoId: string
  repoPath: string
  repoLabel: string
  /** The row's host: a twin's two rows share repoId and can share repoPath. */
  hostId: ExecutionHostId
  sourceKey: string
  sources: WorkItemsCacheSources | null
  error: WorkItemsCacheError | null
}

export type TaskPageWorkItemsFetchOptions = {
  force: boolean
  noCache: boolean
}

type WorkItemsCache = Record<string, CacheEntry<readonly GitHubWorkItem[]>>
export type TaskPageWorkItemPages = readonly (GitHubWorkItem[] | null)[]

export function deriveTaskPageGitHubWorkItemsFetchOptions(
  forcedFetch: boolean,
  shouldProbeOnLanding: boolean
): TaskPageWorkItemsFetchOptions {
  return {
    force: forcedFetch || shouldProbeOnLanding,
    noCache: forcedFetch
  }
}

// Why canonical: the fetch keys by the row's execution host, and an SSH row may carry only connectionId.
function taskPageRepoCacheScope(repo: TaskPageRepoCacheInput): string {
  return repo.sourceCacheScope ?? getRepoExecutionHostId(repo)
}

function taskPageRepoSourceKey(repo: TaskPageRepoCacheInput): string {
  return `${repo.id}::${taskPageRepoCacheScope(repo)}${repo.candidateOwner ? `::${repo.candidateOwner}` : ''}`
}

export type TaskPageRepoCacheRow = { sourceKey: string; cacheKey: string; binding?: string }

export function getTaskPageRepoCacheRows(
  repos: readonly TaskPageRepoCacheRowInput[],
  limit: number,
  query: string
): TaskPageRepoCacheRow[] {
  return repos.map((repo) => {
    const binding = githubTaskBinding(repo)
    return {
      sourceKey: taskPageRepoSourceKey(repo),
      binding,
      cacheKey: workItemsCacheKey(repo.id, limit, query, taskPageRepoCacheScope(repo), binding)
    }
  })
}

type TaskPageWorkItemsCacheSelection = {
  current: (CacheEntry<readonly GitHubWorkItem[]> | undefined)[]
  /** Source displays only: rows, notices, errors and Retry read `current`. */
  display: (CacheEntry<readonly GitHubWorkItem[]> | undefined)[]
}

/**
 * Entries are keyed by query but sources are repo-level, so while a row's new query has no entry, source displays
 * keep reading (live) the row's last committed current entry. A present entry wins even when unresolved, and a
 * query the fetch rejects as too large claims nothing. Unchanged arrays are reused so subscribers skip renders.
 */
export function createTaskPageWorkItemsCacheSelector(
  rows: readonly TaskPageRepoCacheRow[],
  queryFetchable: boolean,
  getDisplayCacheKey: (sourceKey: string) => string | undefined,
  getCandidates?: (sourceKey: string) => CacheEntry<readonly GitHubWorkItem[]> | undefined
): (workItemsCache: WorkItemsCache) => TaskPageWorkItemsCacheSelection {
  let last: TaskPageWorkItemsCacheSelection = { current: [], display: [] }
  return (workItemsCache) => {
    const current: TaskPageWorkItemsCacheSelection['current'] = []
    const display: TaskPageWorkItemsCacheSelection['display'] = []
    for (const row of rows) {
      const entry = workItemsCache[row.cacheKey]
      current.push(entry)
      if (entry || !queryFetchable) {
        display.push(entry)
        continue
      }
      const displayKey = getDisplayCacheKey(row.sourceKey)
      const previous = displayKey === undefined ? undefined : workItemsCache[displayKey]
      display.push(
        previous && (!row.binding || previous.sourceBinding === row.binding)
          ? previous
          : getCandidates?.(row.sourceKey)
      )
    }
    const next = {
      current: shallow(current, last.current) ? last.current : current,
      display: shallow(display, last.display) ? last.display : display
    }
    if (next.current !== last.current || next.display !== last.display) {
      last = next
    }
    return last
  }
}

export function buildTaskPageRepoSourceState(
  repos: readonly TaskPageRepoCacheInput[],
  entries: readonly (CacheEntry<readonly GitHubWorkItem[]> | undefined)[]
): TaskPageRepoSourceState[] {
  return repos.map((repo, index) => {
    const entry = entries[index]
    return {
      repoId: repo.id,
      repoPath: repo.path,
      repoLabel: repo.displayName || repo.path,
      hostId: getRepoExecutionHostId(repo),
      sourceKey: taskPageRepoSourceKey(repo),
      sources: entry?.sources ?? null,
      error: entry?.error ?? null
    }
  })
}

export type TaskPageFailedSourceRepo = {
  repoId: string
  sourceKey: string
  label: string
  message: string
  errorType: ClassifiedError['type']
}

function canonicalHost(hostId: ExecutionHostId): ExecutionHostId {
  return canonicalExecutionHostId(hostId) ?? hostId
}

function matchFailedRepoToSourceState(
  repos: readonly (TaskPageRepoCacheInput & { displayName?: string })[],
  stateBySourceKey: ReadonlyMap<string, TaskPageRepoSourceState>,
  failed: GitHubWorkItemsFailedRepo
): {
  repo: TaskPageRepoCacheInput & { displayName?: string }
  state: TaskPageRepoSourceState
} | null {
  const candidates: {
    repo: TaskPageRepoCacheInput & { displayName?: string }
    state: TaskPageRepoSourceState
  }[] = []
  for (const repo of repos) {
    if (repo.id !== failed.repoId) {
      continue
    }
    const state = stateBySourceKey.get(taskPageRepoSourceKey(repo))
    if (state) {
      candidates.push({ repo, state })
    }
  }
  if (candidates.length === 0) {
    return null
  }
  if (failed.sourceContext?.provider === 'github') {
    const failedScope = getTaskSourceCacheScope(failed.sourceContext)
    const exactScopeMatch = candidates.find(({ repo }) => repo.sourceCacheScope === failedScope)
    if (exactScopeMatch) {
      return exactScopeMatch
    }
  }
  const hasExplicitHost = Boolean(failed.sourceContext?.hostId || failed.executionHostId)
  if (hasExplicitHost) {
    const failedHost = canonicalHost(
      failed.sourceContext?.hostId ??
        getRepoExecutionHostId({ executionHostId: failed.executionHostId })
    )
    const hostMatches = candidates.filter(({ state }) => canonicalHost(state.hostId) === failedHost)
    if (hostMatches.length > 0) {
      return (
        hostMatches.find(({ state }) => state.repoPath === failed.path) ?? hostMatches[0] ?? null
      )
    }
    return null
  }
  const pathMatch = candidates.find(({ state }) => state.repoPath === failed.path)
  if (pathMatch) {
    return pathMatch
  }
  const localMatch = candidates.find(({ state }) => state.hostId === LOCAL_EXECUTION_HOST_ID)
  return localMatch ?? (candidates.length === 1 ? (candidates[0] ?? null) : null)
}

/** Match fetch-level repo failures to selected repos, deduplicating repos already covered by cached errors. */
export function resolveTaskPageFailedSourceRepos(
  repos: readonly (TaskPageRepoCacheInput & { displayName?: string })[],
  sourceState: readonly TaskPageRepoSourceState[],
  failedRepos: readonly GitHubWorkItemsFailedRepo[]
): {
  failedCount: number
  failedSourceRepos: TaskPageFailedSourceRepo[]
} {
  if (failedRepos.length === 0) {
    return { failedCount: 0, failedSourceRepos: [] }
  }
  const stateBySourceKey = new Map<string, TaskPageRepoSourceState>()
  const erroredSourceKeys = new Set<string>()
  for (const state of sourceState) {
    stateBySourceKey.set(state.sourceKey, state)
    if (state.error) {
      erroredSourceKeys.add(state.sourceKey)
    }
  }
  const matchedSourceKeys = new Set<string>()
  const failedSourceRepos: TaskPageFailedSourceRepo[] = []
  for (const failed of failedRepos) {
    const matched = matchFailedRepoToSourceState(repos, stateBySourceKey, failed)
    if (!matched) {
      continue
    }
    const { repo, state } = matched
    if (matchedSourceKeys.has(state.sourceKey)) {
      continue
    }
    matchedSourceKeys.add(state.sourceKey)
    if (erroredSourceKeys.has(state.sourceKey)) {
      continue
    }
    failedSourceRepos.push({
      repoId: state.repoId,
      sourceKey: state.sourceKey,
      label: repo.displayName || state.repoPath,
      message: failed.message,
      errorType: failed.errorType
    })
  }
  return {
    failedCount: matchedSourceKeys.size,
    failedSourceRepos
  }
}

export type TaskPageUnresolvedSourceRepo = {
  repoId: string
  sourceKey: string
  label: string
}

/** Surface fetched both-null sources as unresolved; null means unfetched, and a non-null source can have genuine zero results. */
export function selectTaskPageUnresolvedSourceRepos(
  repos: readonly (TaskPageRepoCacheInput & { displayName?: string })[],
  sourceState: readonly TaskPageRepoSourceState[]
): TaskPageUnresolvedSourceRepo[] {
  const stateBySourceKey = new Map(sourceState.map((state) => [state.sourceKey, state]))
  const unresolved: TaskPageUnresolvedSourceRepo[] = []
  for (const repo of repos) {
    const state = stateBySourceKey.get(taskPageRepoSourceKey(repo))
    if (
      state?.sources &&
      !state.sources.ineligible &&
      !state.sources.issues &&
      !state.sources.prs &&
      !state.error
    ) {
      unresolved.push({
        repoId: repo.id,
        sourceKey: state.sourceKey,
        label: repo.displayName ?? repo.path
      })
    }
  }
  return unresolved
}

export function reconcileTaskPagePagesWithWorkItemsCache(
  pages: TaskPageWorkItemPages,
  entries: readonly (CacheEntry<readonly GitHubWorkItem[]> | undefined)[]
): (GitHubWorkItem[] | null)[] {
  const cachedItems = new Map<string, GitHubWorkItem>()
  for (const entry of entries) {
    for (const item of entry?.data ?? []) {
      cachedItems.set(taskPageWorkItemKey(item), item)
    }
  }

  let changed = false
  const nextPages = pages.map((page) => {
    if (!page) {
      return null
    }
    let pageChanged = false
    const nextPage = page.map((item) => {
      const cached = cachedItems.get(taskPageWorkItemKey(item))
      if (!cached || cached === item) {
        return item
      }
      pageChanged = true
      changed = true
      return cached
    })
    return pageChanged ? nextPage : page
  })

  return changed ? nextPages : (pages as (GitHubWorkItem[] | null)[])
}

export function shouldReplaceTaskPageItemsAfterRefresh(
  currentItems: readonly GitHubWorkItem[],
  refreshedItems: readonly GitHubWorkItem[]
): boolean {
  if (currentItems.length !== refreshedItems.length) {
    return true
  }
  const currentKeys = new Set(currentItems.map(taskPageWorkItemKey))
  for (const item of refreshedItems) {
    if (!currentKeys.has(taskPageWorkItemKey(item))) {
      return true
    }
  }
  return false
}

export function reconcileTaskPageItemsAfterLandingRefresh(
  currentItems: readonly GitHubWorkItem[],
  refreshedItems: readonly GitHubWorkItem[]
): GitHubWorkItem[] {
  if (shouldReplaceTaskPageItemsAfterRefresh(currentItems, refreshedItems)) {
    return [...refreshedItems]
  }

  const refreshedByKey = new Map(refreshedItems.map((item) => [taskPageWorkItemKey(item), item]))
  let changed = false
  const next = currentItems.map((item) => {
    const refreshed = refreshedByKey.get(taskPageWorkItemKey(item))
    if (
      !refreshed ||
      taskPageWorkItemStatusSignature(item) === taskPageWorkItemStatusSignature(refreshed)
    ) {
      return item
    }
    changed = true
    return refreshed
  })
  return changed ? next : (currentItems as GitHubWorkItem[])
}

export function shouldResetTaskPagePaginationAfterLandingRefresh(
  currentFirstPage: readonly GitHubWorkItem[],
  refreshedItems: readonly GitHubWorkItem[]
): boolean {
  if (shouldReplaceTaskPageItemsAfterRefresh(currentFirstPage, refreshedItems)) {
    return true
  }
  if (
    taskPageWorkItemKeyOrderSignature(currentFirstPage) !==
    taskPageWorkItemKeyOrderSignature(refreshedItems)
  ) {
    return true
  }
  return (
    taskPageWorkItemPaginationBoundary(currentFirstPage) !==
    taskPageWorkItemPaginationBoundary(refreshedItems)
  )
}

export function reconcileTaskPagePagesAfterLandingRefresh(
  pages: TaskPageWorkItemPages,
  refreshedItems: readonly GitHubWorkItem[]
): (GitHubWorkItem[] | null)[] {
  const firstPage = pages[0] ?? []
  if (shouldResetTaskPagePaginationAfterLandingRefresh(firstPage, refreshedItems)) {
    return [[...refreshedItems]]
  }
  const nextFirstPage = reconcileTaskPageItemsAfterLandingRefresh(firstPage, refreshedItems)
  if (nextFirstPage === firstPage) {
    return pages as (GitHubWorkItem[] | null)[]
  }
  return [nextFirstPage, ...pages.slice(1)]
}
