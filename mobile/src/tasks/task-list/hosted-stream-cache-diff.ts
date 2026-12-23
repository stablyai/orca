import type { QueryClient } from '@tanstack/react-query'
import type { TaskProvider } from '../../../../src/shared/work-items/task-providers'
import { hostScopeKey } from '../../query/host-query-key'
import type { RepoSummary } from '../mobile-tasks-provider-detail-types'
import type { GitLabView } from '../mobile-tasks-view-state-types'
import {
  hasDroppedHostedRepo,
  isWideningFromRecordedSelection,
  parseTaskRepoKey,
  taskStreamSourceSignature,
  type HostedSourceRepoChange
} from '../repositories/hosted-repo-selection'
import { taskListStorage, taskStreamStorage } from '../screen-state/task-query-storage'
import { matchesStreamProvider } from './task-stream-state-match'

const EMPTY_REPO_SELECTION: ReadonlySet<string> = new Set()

export function createTaskCacheMatchers(args: {
  provider?: TaskProvider
  gitlabView?: GitLabView
  queryHashes?: ReadonlySet<string>
  listRepoKeys?: ReadonlySet<string>
}) {
  const { provider, gitlabView, queryHashes, listRepoKeys } = args
  const matches = (queryKey: readonly unknown[]) =>
    matchesStreamProvider(queryKey, provider, gitlabView)
  return {
    matches,
    matchesStream: (entry: { queryKey: readonly unknown[]; queryHash: string }) =>
      (!queryHashes || queryHashes.has(entry.queryHash)) && matches(entry.queryKey),
    matchesList: (queryKey: readonly unknown[]) =>
      listRepoKeys !== undefined
        ? matchesGitHubListRepoKeys(queryKey, listRepoKeys)
        : queryHashes === undefined && matches(queryKey)
  }
}

export type StreamEpochTracker = {
  all: number
  byProvider: Partial<Record<TaskProvider, number>>
  byGitLabView: Partial<Record<GitLabView, number>>
  byQueryHash: Record<string, number>
}

export function createStreamEpochTracker(): StreamEpochTracker {
  return { all: 0, byProvider: {}, byGitLabView: {}, byQueryHash: {} }
}

export function readStreamEpoch(
  tracker: StreamEpochTracker,
  provider: TaskProvider,
  gitlabView?: GitLabView,
  queryHash?: string
): number {
  return (
    tracker.all +
    (tracker.byProvider[provider] ?? 0) +
    (provider === 'gitlab' && gitlabView ? (tracker.byGitLabView[gitlabView] ?? 0) : 0) +
    (queryHash ? (tracker.byQueryHash[queryHash] ?? 0) : 0)
  )
}

export function bumpStreamEpoch(
  tracker: StreamEpochTracker,
  target: { provider?: TaskProvider; gitlabView?: GitLabView; queryHashes?: ReadonlySet<string> }
): void {
  if (target.queryHashes) {
    for (const hash of target.queryHashes) {
      tracker.byQueryHash[hash] = (tracker.byQueryHash[hash] ?? 0) + 1
    }
  } else if (target.provider === 'gitlab' && target.gitlabView) {
    tracker.byGitLabView[target.gitlabView] = (tracker.byGitLabView[target.gitlabView] ?? 0) + 1
  } else if (target.provider) {
    tracker.byProvider[target.provider] = (tracker.byProvider[target.provider] ?? 0) + 1
  } else {
    tracker.all += 1
  }
}

export type TargetedHostedSync = {
  resetStreamHashes: Set<string>
  invalidateStreamHashes: Set<string>
  resetGitHubListRepoKeys: Set<string>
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
  if (!params) {
    return null
  }
  if (params.provider === 'github') {
    return typeof params.repos === 'string'
      ? { kind: 'repo', provider: 'github', repoKey: params.repos }
      : null
  }
  if (params.provider === 'gitlab') {
    if (params.view === 'todos') {
      return typeof params.inboxSource === 'string'
        ? { kind: 'gitlab-todos', inboxSource: params.inboxSource }
        : null
    }
    return typeof params.repos === 'string'
      ? { kind: 'repo', provider: 'gitlab', repoKey: params.repos }
      : null
  }
  return null
}

function parseGitHubListRepoKey(queryKey: readonly unknown[]): string | null {
  const params = queryParams(queryKey)
  return params?.provider === 'github' && typeof params.repos === 'string' ? params.repos : null
}

export function matchesGitHubListRepoKeys(
  queryKey: readonly unknown[],
  repoKeys: ReadonlySet<string>
): boolean {
  if (repoKeys.size === 0) {
    return false
  }
  const repoKey = parseGitHubListRepoKey(queryKey)
  return repoKey !== null && repoKeys.has(repoKey)
}

function emptySync(): TargetedHostedSync {
  return {
    resetStreamHashes: new Set(),
    invalidateStreamHashes: new Set(),
    resetGitHubListRepoKeys: new Set()
  }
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
  const repoSignatures = new Map<string, string>()
  const todoSignatures = new Map<string, string>()
  const getRepoSig = (repoKey: string) => {
    let sig = repoSignatures.get(repoKey)
    if (sig === undefined) {
      sig = taskStreamSourceSignature(repos, parseTaskRepoKey(repoKey), null, false)
      repoSignatures.set(repoKey, sig)
    }
    return sig
  }
  const getTodoSig = (inboxSource: string) => {
    let sig = todoSignatures.get(inboxSource)
    if (sig === undefined) {
      sig = taskStreamSourceSignature(repos, EMPTY_REPO_SELECTION, inboxSource || null, true)
      todoSignatures.set(inboxSource, sig)
    }
    return sig
  }
  const isStaleRepoSnapshot = (recorded: string, repoKey: string) =>
    !isWideningFromRecordedSelection(recorded, repos, parseTaskRepoKey(repoKey)) &&
    hasDroppedHostedRepo(recorded, getRepoSig(repoKey))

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
        sync.resetGitHubListRepoKeys.add(parsed.repoKey)
      }
    }
  }
  for (const query of cache.findAll({
    queryKey: [...hostScopeKey(hostId), taskListStorage.family]
  })) {
    const recorded = readSnapshotSource(queryClient, query.queryHash)
    const repoKey = recorded !== undefined ? parseGitHubListRepoKey(query.queryKey) : null
    if (repoKey !== null && recorded !== undefined && isStaleRepoSnapshot(recorded, repoKey)) {
      sync.resetGitHubListRepoKeys.add(repoKey)
    }
  }
  return sync
}

export function diffCachedHostedQueries(args: {
  queryClient: QueryClient
  hostId: string
  diffForRepoKey: (repoKey: string) => HostedSourceRepoChange
  diffForInbox: (inboxSource: string) => HostedSourceRepoChange
}): TargetedHostedSync {
  const { queryClient, hostId, diffForRepoKey, diffForInbox } = args
  const sync = emptySync()
  const cache = queryClient.getQueryCache()
  for (const query of cache.findAll({
    queryKey: [...hostScopeKey(hostId), taskStreamStorage.family]
  })) {
    const parsed = parseCachedHostedStreamParams(query.queryKey)
    if (!parsed) {
      continue
    }
    if (parsed.kind === 'gitlab-todos') {
      const diff = diffForInbox(parsed.inboxSource)
      if (diff.gitlabTodoSourceChanged) {
        ;(diff.droppedGitlabTodoSource ? sync.resetStreamHashes : sync.invalidateStreamHashes).add(
          query.queryHash
        )
      }
      continue
    }
    const diff = diffForRepoKey(parsed.repoKey)
    if (!diff.reposChanged || diff.widenedFromSelection) {
      continue
    }
    if (diff.droppedRepos) {
      sync.resetStreamHashes.add(query.queryHash)
      if (parsed.provider === 'github') {
        sync.resetGitHubListRepoKeys.add(parsed.repoKey)
      }
    } else {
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
    const diff = diffForRepoKey(repoKey)
    if (diff.reposChanged && !diff.widenedFromSelection && diff.droppedRepos) {
      sync.resetGitHubListRepoKeys.add(repoKey)
    }
  }
  return sync
}
