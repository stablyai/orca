import type { QueryClient } from '@tanstack/react-query'
import type { TaskProvider } from '../../../../src/shared/work-items/task-providers'
import { hostScopeKey } from '../../query/host-query-key'
import type { RepoSummary } from '../mobile-tasks-provider-detail-types'
import type { GitLabView } from '../mobile-tasks-view-state-types'
import {
  createHostedRepoIndex,
  createRecordedHostedRepoClassifier,
  parseTaskRepoKey,
  resolveSourceSignatureWithIndex,
  resolveTodoSignatureWithIndex,
  type HostedRepoIndex,
  type HostedSourceRepoChange,
  type RecordedHostedSnapshotAction
} from '../repositories/hosted-repo-selection'
import { taskListStorage, taskStreamStorage } from '../screen-state/task-query-storage'
import { matchesStreamProvider } from './task-stream-state-match'

export {
  resolveActiveGitHubListReload,
  type ActiveGitHubListReloadPlan
} from './active-github-list-reload'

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
  | { kind: 'repo'; provider: 'github' | 'gitlab' | 'gitea'; repoKey: string }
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
  if (
    !params ||
    (params.provider !== 'github' && params.provider !== 'gitlab' && params.provider !== 'gitea')
  ) {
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
  const classifier = createRecordedHostedRepoClassifier(getIndex)
  const classifyRepo = (recorded: string, repoKey: string): RecordedHostedSnapshotAction =>
    classifier.classify({
      recorded,
      selectedRepoIds: getParsedRepoKey(repoKey),
      nextSignature: getRepoSig(repoKey),
      cacheKey: repoKey
    })
  const classifyTodo = (recorded: string, inboxSource: string): RecordedHostedSnapshotAction => {
    const nextSig = getTodoSig(inboxSource)
    return recorded === nextSig
      ? 'keep'
      : classifier.hasDropped(recorded, nextSig)
        ? 'reset'
        : 'invalidate'
  }
  return { classifyRepo, classifyTodo }
}

function combineHostedSyncAction(
  recordedAction: RecordedHostedSnapshotAction,
  inFlightAction: RecordedHostedSnapshotAction
): RecordedHostedSnapshotAction {
  if (recordedAction === 'reset') {
    return 'reset'
  }
  if (recordedAction === 'invalidate' || inFlightAction !== 'keep') {
    return 'invalidate'
  }
  return 'keep'
}

function collectHostedQuerySync(args: {
  queryClient: QueryClient
  hostId: string
  readSnapshotSource: (queryClient: QueryClient, queryHash: string) => string | undefined
  readInFlightSource?: (queryClient: QueryClient, queryHash: string) => string | undefined
  classifyStream: (
    parsed: CachedHostedStreamParams,
    recorded: string | undefined,
    inFlight: string | undefined
  ) => RecordedHostedSnapshotAction
  shouldResetList: (repoKey: string, recorded: string | undefined) => boolean
}): TargetedHostedSync {
  const { queryClient, hostId, readSnapshotSource, readInFlightSource } = args
  const sync = emptySync()
  const staleGitHubRepoKeys = new Set<string>()
  const cache = queryClient.getQueryCache()
  for (const query of cache.findAll({
    queryKey: [...hostScopeKey(hostId), taskStreamStorage.family]
  })) {
    const parsed = parseCachedHostedStreamParams(query.queryKey)
    if (!parsed) {
      continue
    }
    const action = args.classifyStream(
      parsed,
      readSnapshotSource(queryClient, query.queryHash),
      readInFlightSource?.(queryClient, query.queryHash)
    )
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
      args.shouldResetList(repoKey, recorded)
    ) {
      sync.resetListHashes.add(query.queryHash)
    }
  }
  return sync
}

export function staleCachedHostedQueries(args: {
  queryClient: QueryClient
  hostId: string
  repos: readonly RepoSummary[]
  readSnapshotSource: (queryClient: QueryClient, queryHash: string) => string | undefined
  readInFlightSource?: (queryClient: QueryClient, queryHash: string) => string | undefined
}): TargetedHostedSync {
  if (args.repos.length === 0) {
    return emptySync()
  }
  let repoIndex: HostedRepoIndex | null = null
  const { classifyRepo, classifyTodo } = createSelectionSignatureCache(
    () => (repoIndex ??= createHostedRepoIndex(args.repos))
  )
  const classifyParsed = (parsed: CachedHostedStreamParams, sig: string) =>
    parsed.kind === 'gitlab-todos'
      ? classifyTodo(sig, parsed.inboxSource)
      : classifyRepo(sig, parsed.repoKey)
  return collectHostedQuerySync({
    ...args,
    classifyStream: (parsed, recorded, inFlight) => {
      if (recorded !== undefined && classifyParsed(parsed, recorded) === 'reset') {
        return 'reset'
      }
      return inFlight !== undefined && classifyParsed(parsed, inFlight) !== 'keep'
        ? 'invalidate'
        : 'keep'
    },
    shouldResetList: (repoKey, recorded) =>
      recorded !== undefined && classifyRepo(recorded, repoKey) === 'reset'
  })
}

export function diffCachedHostedQueries(args: {
  queryClient: QueryClient
  hostId: string
  nextIndex: HostedRepoIndex
  readSnapshotSource: (queryClient: QueryClient, queryHash: string) => string | undefined
  readInFlightSource?: (queryClient: QueryClient, queryHash: string) => string | undefined
  diffForRepoKey: (repoKey: string) => HostedSourceRepoChange
  diffForInbox: (inboxSource: string) => HostedSourceRepoChange
}): TargetedHostedSync {
  const { classifyRepo, classifyTodo } = createSelectionSignatureCache(() => args.nextIndex)
  const actionForRepo = (
    repoKey: string,
    recorded: string | undefined
  ): RecordedHostedSnapshotAction => {
    if (recorded !== undefined) {
      return classifyRepo(recorded, repoKey)
    }
    const diff = args.diffForRepoKey(repoKey)
    return !diff.reposChanged || diff.widenedFromSelection
      ? 'keep'
      : diff.droppedRepos
        ? 'reset'
        : 'invalidate'
  }
  const actionForTodo = (
    inboxSource: string,
    recorded: string | undefined
  ): RecordedHostedSnapshotAction => {
    if (recorded !== undefined) {
      return classifyTodo(recorded, inboxSource)
    }
    const diff = args.diffForInbox(inboxSource)
    return !diff.gitlabTodoSourceChanged
      ? 'keep'
      : diff.droppedGitlabTodoSource
        ? 'reset'
        : 'invalidate'
  }
  return collectHostedQuerySync({
    ...args,
    classifyStream: (parsed, recorded, inFlight) => {
      const recordedAction =
        parsed.kind === 'gitlab-todos'
          ? actionForTodo(parsed.inboxSource, recorded)
          : actionForRepo(parsed.repoKey, recorded)
      const inFlightAction =
        inFlight === undefined
          ? 'keep'
          : parsed.kind === 'gitlab-todos'
            ? classifyTodo(inFlight, parsed.inboxSource)
            : classifyRepo(inFlight, parsed.repoKey)
      return combineHostedSyncAction(recordedAction, inFlightAction)
    },
    shouldResetList: (repoKey, recorded) => actionForRepo(repoKey, recorded) === 'reset'
  })
}
