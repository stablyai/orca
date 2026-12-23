import type { QueryClient } from '@tanstack/react-query'
import type { TaskProvider } from '../../../../src/shared/work-items/task-providers'
import { hostScopeKey } from '../../query/host-query-key'
import type { RepoSummary } from '../mobile-tasks-provider-detail-types'
import type { GitLabView } from '../mobile-tasks-view-state-types'
import {
  classifyRecordedHostedRepoChange,
  createHostedRepoIndex,
  diffServerRepoListChange,
  hasDroppedHostedRepo,
  parseTaskRepoKey,
  resolveSourceSignatureWithIndex,
  resolveTodoSignatureWithIndex,
  type HostedRepoIndex,
  type HostedSourceRepoChange,
  type RecordedHostedSnapshotAction
} from '../repositories/hosted-repo-selection'
import { taskListStorage, taskStreamStorage } from '../screen-state/task-query-storage'
import { matchesStreamProvider } from './task-stream-state-match'

export function createTaskCacheMatchers(args: {
  provider?: TaskProvider
  gitlabView?: GitLabView
  queryHashes?: ReadonlySet<string>
  listQueryHashes?: ReadonlySet<string>
}) {
  const { provider, gitlabView, queryHashes, listQueryHashes } = args
  const matches = (queryKey: readonly unknown[]) =>
    matchesStreamProvider(queryKey, provider, gitlabView)
  return {
    matches,
    matchesStream: (entry: { queryKey: readonly unknown[]; queryHash: string }) =>
      (!queryHashes || queryHashes.has(entry.queryHash)) && matches(entry.queryKey),
    matchesList: (entry: { queryKey: readonly unknown[]; queryHash: string }) =>
      listQueryHashes !== undefined
        ? listQueryHashes.has(entry.queryHash)
        : queryHashes === undefined && matches(entry.queryKey)
  }
}

export type TargetedHostedSync = {
  resetStreamHashes: Set<string>
  invalidateStreamHashes: Set<string>
  resetListHashes: Set<string>
}

type CachedHostedStreamParams =
  | { kind: 'repo'; provider: 'github' | 'gitlab'; repoKey: string }
  | { kind: 'gitlab-todos'; inboxSource: string }

function queryParams(queryKey: readonly unknown[]): Record<string, unknown> | null {
  const params = queryKey[4]
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrowing non-null object query params for key inspection.
  return typeof params === 'object' && params !== null ? (params as Record<string, unknown>) : null
}

function parseCachedHostedStreamParams(
  queryKey: readonly unknown[]
): CachedHostedStreamParams | null {
  const params = queryParams(queryKey)
  if (!params || (params.provider !== 'github' && params.provider !== 'gitlab')) {
    return null
  }
  if (params.provider === 'gitlab' && params.view === 'todos') {
    return typeof params.inboxSource === 'string'
      ? { kind: 'gitlab-todos', inboxSource: params.inboxSource }
      : null
  }
  return typeof params.repos === 'string'
    ? { kind: 'repo', provider: params.provider, repoKey: params.repos }
    : null
}

function parseGitHubListRepoKey(queryKey: readonly unknown[]): string | null {
  const params = queryParams(queryKey)
  return params?.provider === 'github' && typeof params.repos === 'string' ? params.repos : null
}

function emptySync(): TargetedHostedSync {
  return {
    resetStreamHashes: new Set(),
    invalidateStreamHashes: new Set(),
    resetListHashes: new Set()
  }
}

function memoizeStringKey<T>(compute: (key: string) => T): (key: string) => T {
  const cache = new Map<string, T>()
  return (key) => {
    if (cache.has(key)) {
      return cache.get(key)!
    }
    const value = compute(key)
    cache.set(key, value)
    return value
  }
}

function createSelectionSignatureCache(getIndex: () => HostedRepoIndex) {
  const getParsedRepoKey = memoizeStringKey(parseTaskRepoKey)
  const getRepoSig = memoizeStringKey((repoKey) =>
    resolveSourceSignatureWithIndex(getIndex(), getParsedRepoKey(repoKey))
  )
  const getTodoSig = memoizeStringKey((inboxSource) =>
    resolveTodoSignatureWithIndex(getIndex(), inboxSource || null)
  )
  return { getParsedRepoKey, getRepoSig, getTodoSig }
}

export function staleCachedHostedQueries(args: {
  queryClient: QueryClient
  hostId: string
  repos: readonly RepoSummary[]
  readSnapshotSource: (queryClient: QueryClient, queryHash: string) => string | undefined
}): TargetedHostedSync {
  const { queryClient, hostId, repos, readSnapshotSource } = args
  const sync = emptySync()
  if (repos.length === 0) {
    return sync
  }
  let repoIndex: HostedRepoIndex | null = null
  const getIndex = () => (repoIndex ??= createHostedRepoIndex(repos))
  const { getParsedRepoKey, getRepoSig, getTodoSig } = createSelectionSignatureCache(getIndex)
  const isStaleRepoSnapshot = (recorded: string, repoKey: string) =>
    classifyRecordedHostedRepoChange({
      recorded,
      nextIndex: getIndex(),
      selectedRepoIds: getParsedRepoKey(repoKey),
      nextSignature: getRepoSig(repoKey)
    }) === 'reset'

  const staleGitHubRepoKeys = new Set<string>()
  const cache = queryClient.getQueryCache()
  for (const query of cache.findAll({
    queryKey: [...hostScopeKey(hostId), taskStreamStorage.family]
  })) {
    const recorded = readSnapshotSource(queryClient, query.queryHash)
    const parsed = recorded !== undefined ? parseCachedHostedStreamParams(query.queryKey) : null
    if (!parsed || recorded === undefined) {
      continue
    }
    if (parsed.kind === 'gitlab-todos') {
      if (hasDroppedHostedRepo(recorded, getTodoSig(parsed.inboxSource))) {
        sync.resetStreamHashes.add(query.queryHash)
      }
    } else if (isStaleRepoSnapshot(recorded, parsed.repoKey)) {
      sync.resetStreamHashes.add(query.queryHash)
      if (parsed.provider === 'github') {
        staleGitHubRepoKeys.add(parsed.repoKey)
      }
    }
  }
  for (const query of cache.findAll({
    queryKey: [...hostScopeKey(hostId), taskListStorage.family]
  })) {
    const repoKey = parseGitHubListRepoKey(query.queryKey)
    if (repoKey === null) {
      continue
    }
    const recorded = readSnapshotSource(queryClient, query.queryHash)
    if (
      recorded !== undefined
        ? isStaleRepoSnapshot(recorded, repoKey)
        : staleGitHubRepoKeys.has(repoKey)
    ) {
      sync.resetListHashes.add(query.queryHash)
    }
  }
  return sync
}

export function diffCachedHostedQueries(args: {
  queryClient: QueryClient
  hostId: string
  nextIndex: HostedRepoIndex
  readSnapshotSource: (queryClient: QueryClient, queryHash: string) => string | undefined
  diffForRepoKey: (repoKey: string) => HostedSourceRepoChange
  diffForInbox: (inboxSource: string) => HostedSourceRepoChange
}): TargetedHostedSync {
  const { queryClient, hostId, nextIndex, readSnapshotSource, diffForRepoKey, diffForInbox } = args
  const sync = emptySync()
  const { getParsedRepoKey, getRepoSig, getTodoSig } = createSelectionSignatureCache(
    () => nextIndex
  )
  const actionForRepo = (
    repoKey: string,
    recorded: string | undefined
  ): RecordedHostedSnapshotAction => {
    if (recorded !== undefined) {
      return classifyRecordedHostedRepoChange({
        recorded,
        nextIndex,
        selectedRepoIds: getParsedRepoKey(repoKey),
        nextSignature: getRepoSig(repoKey)
      })
    }
    const diff = diffForRepoKey(repoKey)
    if (!diff.reposChanged || diff.widenedFromSelection) {
      return 'keep'
    }
    return diff.droppedRepos ? 'reset' : 'invalidate'
  }
  const actionForTodo = (
    inboxSource: string,
    recorded: string | undefined
  ): RecordedHostedSnapshotAction => {
    if (recorded !== undefined) {
      const nextSig = getTodoSig(inboxSource)
      return recorded === nextSig
        ? 'keep'
        : hasDroppedHostedRepo(recorded, nextSig)
          ? 'reset'
          : 'invalidate'
    }
    const diff = diffForInbox(inboxSource)
    return !diff.gitlabTodoSourceChanged
      ? 'keep'
      : diff.droppedGitlabTodoSource
        ? 'reset'
        : 'invalidate'
  }
  const staleGitHubRepoKeys = new Set<string>()
  const cache = queryClient.getQueryCache()
  for (const query of cache.findAll({
    queryKey: [...hostScopeKey(hostId), taskStreamStorage.family]
  })) {
    const parsed = parseCachedHostedStreamParams(query.queryKey)
    if (!parsed) {
      continue
    }
    const recorded = readSnapshotSource(queryClient, query.queryHash)
    const action =
      parsed.kind === 'gitlab-todos'
        ? actionForTodo(parsed.inboxSource, recorded)
        : actionForRepo(parsed.repoKey, recorded)
    if (action === 'reset') {
      sync.resetStreamHashes.add(query.queryHash)
      if (parsed.kind === 'repo' && parsed.provider === 'github') {
        staleGitHubRepoKeys.add(parsed.repoKey)
      }
    } else if (action === 'invalidate') {
      sync.invalidateStreamHashes.add(query.queryHash)
    }
  }
  for (const query of cache.findAll({
    queryKey: [...hostScopeKey(hostId), taskListStorage.family]
  })) {
    const repoKey = parseGitHubListRepoKey(query.queryKey)
    if (repoKey === null) {
      continue
    }
    const recorded = readSnapshotSource(queryClient, query.queryHash)
    if (
      (recorded === undefined && staleGitHubRepoKeys.has(repoKey)) ||
      actionForRepo(repoKey, recorded) === 'reset'
    ) {
      sync.resetListHashes.add(query.queryHash)
    }
  }
  return sync
}

export type ActiveGitHubListReloadPlan =
  | { kind: 'keep' }
  | { kind: 'reload'; droppedRepos: boolean }

export function resolveActiveGitHubListReload(args: {
  activeListHash: string
  recorded: string | undefined
  repos: readonly RepoSummary[]
  previousServerRepos: readonly RepoSummary[]
  nextServerRepos: readonly RepoSummary[]
  selectedRepoIds: ReadonlySet<string>
  lastSync: {
    resetListHashes: ReadonlySet<string>
    nextIndex: HostedRepoIndex
    diffSelection: (selectedRepoIds: ReadonlySet<string>) => HostedSourceRepoChange
  } | null
}): ActiveGitHubListReloadPlan {
  const { activeListHash, lastSync, recorded, repos, selectedRepoIds } = args
  if (lastSync?.resetListHashes.has(activeListHash)) {
    return { kind: 'reload', droppedRepos: true }
  }
  if (recorded !== undefined) {
    const nextIndex = lastSync?.nextIndex ?? createHostedRepoIndex(repos)
    const action = classifyRecordedHostedRepoChange({
      recorded,
      nextIndex,
      selectedRepoIds,
      nextSignature: resolveSourceSignatureWithIndex(nextIndex, selectedRepoIds)
    })
    return action === 'keep'
      ? { kind: 'keep' }
      : { kind: 'reload', droppedRepos: action === 'reset' }
  }
  const diff = lastSync
    ? lastSync.diffSelection(selectedRepoIds)
    : diffServerRepoListChange({
        repos,
        previousServerRepos: args.previousServerRepos,
        nextServerRepos: args.nextServerRepos,
        selectedRepoIds
      })
  if (!diff.reposChanged || diff.widenedFromSelection) {
    return { kind: 'keep' }
  }
  return { kind: 'reload', droppedRepos: diff.droppedRepos }
}
