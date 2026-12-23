import { hashKey, type QueryClient } from '@tanstack/react-query'
import { GITHUB_WORK_ITEMS_BATCH_MAX } from '../../../../src/shared/github/work-items/work-item-types'
import type { TaskProvider } from '../../../../src/shared/work-items/task-providers'
import { translate } from '../../i18n/mobile-i18n'
import { holdsRestoredHostQueryData } from '../../query/host-query-persistence'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { RepoSummary } from '../mobile-tasks-provider-detail-types'
import type { GitLabView } from '../mobile-tasks-view-state-types'
import {
  createHostedRepoIndex,
  createRecordedHostedRepoClassifier,
  hostedReposSignature,
  listTaskSourceRepos,
  reconcileRepoSelection,
  resolveSourceSignatureWithIndex,
  resolveTodoSignatureWithIndex,
  type HostedRepoIndex,
  type RecordedHostedRepoClassifier
} from '../repositories/hosted-repo-selection'
import { buildPartialRepositoryNotice } from '../repositories/mobile-tasks-repository-presentation'
import { readTaskList, taskStreamQuery, type TaskListSnapshot } from '../screen-state/task-queries'
import { taskStreamKey } from '../screen-state/task-query-storage'
import type { GitHubItemsPageResult, TasksWslWake } from './github-work-item-list-fetch'
import {
  beginStreamInFlightSource,
  type InFlightStreamSourceHandle
} from './stream-snapshot-sources'
import { readStreamSnapshotSource, recordStreamSnapshotSource } from './task-stream-cache-sync'
import { streamFailure, type StreamFailureScope } from './task-stream-failures'
import { initialGitHubStreamPagination } from './task-stream-pagination'
import type { TaskStream } from './task-streams'

export function githubPageToTaskListSnapshot(
  page: GitHubItemsPageResult,
  repoCount: number
): TaskListSnapshot {
  const failedCount = page.failedRepoIds.length
  if (failedCount === repoCount) {
    throw new Error(
      page.firstError ??
        translate('tasks.listErrors.loadGitHubTasksFailed', 'Failed to load GitHub tasks')
    )
  }
  return {
    items: page.items,
    github: {
      sources: page.sourcesByRepoId,
      sourceErrors: page.sourceErrors,
      sourceFallbacks: page.sourceFallbacks,
      countedTotalPages: null
    },
    incompleteRepoIds: page.incompleteRepoIds,
    pagination: initialGitHubStreamPagination(page.items, repoCount),
    notice: failedCount > 0 ? buildPartialRepositoryNotice(failedCount, repoCount) : ''
  }
}

export function taskListSnapshotFailure(snapshot: TaskListSnapshot): string {
  // A repo's issues can fail while the read succeeds; the section must not look merely empty.
  const failed = snapshot.github?.sourceErrors[0]?.source
  return failed
    ? translate('tasks.legacySurface.loadIssuesFailed', "Couldn't load issues from {{source}}.", {
        source: `${failed.owner}/${failed.repo}`
      })
    : (snapshot.notice ?? '')
}

type StreamReadPlanInput = {
  client: RpcClient
  hostId: string
  queryClient: QueryClient
  streams: readonly TaskStream[]
  reads: Map<string, Promise<string>>
  failures: Readonly<Record<string, string>>
  freshMs: number
  join?: boolean
  repoListEnsureLoaded: () => Promise<RepoSummary[]>
  getCurrentRepos?: () => readonly RepoSummary[]
  getSelectedRepoIds: () => ReadonlySet<string>
  fetchGitHubItemsPage: (
    requestClient: RpcClient,
    queriedRepos: RepoSummary[],
    taskPage?: number,
    isCurrent?: () => boolean,
    options?: { wakeWslDistro?: TasksWslWake; query?: string }
  ) => Promise<GitHubItemsPageResult>
  fetchGitHubItemsBatch: (
    requestClient: RpcClient,
    queriedRepos: RepoSummary[],
    queries: readonly string[],
    taskPage?: number,
    isCurrent?: () => boolean,
    options?: { wakeWslDistro?: TasksWslWake }
  ) => Promise<GitHubItemsPageResult[]>
  readStream: (stream: TaskStream) => Promise<string>
  getInvalidationEpoch: (
    provider: TaskProvider,
    gitlabView?: GitLabView,
    queryHash?: string
  ) => number
  wakeWslDistro?: TasksWslWake
}

export type PlannedStreamRead = {
  key: string
  provider: TaskProvider
  gitlabView?: GitLabView
  failureScope: StreamFailureScope
  startedEpoch: number
  skip: boolean
  start: () => Promise<string>
}

/** Plans each stream read for a tab pass, sharing one batched GitHub repo pass across due GitHub streams. */
export function planStreamReads(input: StreamReadPlanInput): PlannedStreamRead[] {
  let repoIndex: HostedRepoIndex | null | undefined
  let selectedRepoIds: ReadonlySet<string> | undefined
  let repoSignature: string | undefined
  let classifier: RecordedHostedRepoClassifier | undefined
  const getRepoIndex = () => {
    if (repoIndex === undefined) {
      const currentRepos = input.getCurrentRepos?.() ?? []
      repoIndex = currentRepos.length > 0 ? createHostedRepoIndex(currentRepos) : null
    }
    return repoIndex
  }
  const getSelectedRepoIds = () => (selectedRepoIds ??= input.getSelectedRepoIds())
  const getRepoSignature = (index: HostedRepoIndex) =>
    (repoSignature ??= resolveSourceSignatureWithIndex(index, getSelectedRepoIds()))
  const getClassifier = (index: HostedRepoIndex) =>
    (classifier ??= createRecordedHostedRepoClassifier(() => index))

  const entries = input.streams.map((stream) => {
    const queryKey = taskStreamKey(input.hostId, stream.params)
    const key = hashKey(queryKey)
    const out = input.join ? input.reads.get(key) : undefined
    const state = input.queryClient.getQueryState(queryKey)
    const canSkipFresh =
      Boolean(input.join) &&
      !out &&
      !state?.isInvalidated &&
      !holdsRestoredHostQueryData(input.queryClient, key) &&
      Date.now() - (state?.dataUpdatedAt ?? 0) < input.freshMs &&
      !input.failures[key]
    let skip = false
    if (canSkipFresh) {
      const recordedSource =
        stream.provider === 'github' || stream.provider === 'gitlab' || stream.provider === 'gitea'
          ? readStreamSnapshotSource(input.queryClient, key)
          : undefined
      if (recordedSource === undefined) {
        skip = true
      } else {
        const index = getRepoIndex()
        skip =
          !index ||
          (stream.gitlabView === 'todos'
            ? recordedSource === resolveTodoSignatureWithIndex(index, stream.gitlabInbox ?? null)
            : getClassifier(index).classify({
                recorded: recordedSource,
                selectedRepoIds: getSelectedRepoIds(),
                nextSignature: getRepoSignature(index),
                cacheKey: ''
              }) === 'keep')
      }
    }
    return { stream, key, out, skip }
  })
  const dueGitHub = entries.filter(
    (entry) => !entry.skip && !entry.out && entry.stream.provider === 'github'
  )
  const batchable = dueGitHub.length > 1 && dueGitHub.length <= GITHUB_WORK_ITEMS_BATCH_MAX
  const batchIndexByKey = new Map(
    batchable ? dueGitHub.map((entry, index) => [entry.key, index]) : []
  )
  let batchRun: Promise<{
    repoCount: number
    sourceSignature: string
    pages: GitHubItemsPageResult[]
  }> | null = null
  let batchSourceSignature: string | undefined
  const batchInFlightSources = new Map<number, InFlightStreamSourceHandle>()
  const abortedStreams = new Set<number>()
  const consumedStreams = new Set<number>()
  const loadRepos = async () => {
    const all = await input.repoListEnsureLoaded()
    return listTaskSourceRepos(all, reconcileRepoSelection(all, [...input.getSelectedRepoIds()]))
  }
  const startBatch = () =>
    (batchRun ??= (async () => {
      const repos = await loadRepos()
      const sourceSignature = hostedReposSignature(repos)
      batchSourceSignature = sourceSignature
      for (const handle of batchInFlightSources.values()) {
        handle.setSource(sourceSignature)
      }
      if (repos.length === 0) {
        return { repoCount: 0, sourceSignature, pages: [] }
      }
      const pages = await input.fetchGitHubItemsBatch(
        input.client,
        repos,
        dueGitHub.map(({ stream }) => stream.query),
        0,
        () => abortedStreams.size < dueGitHub.length,
        input.wakeWslDistro ? { wakeWslDistro: input.wakeWslDistro } : undefined
      )
      return { repoCount: repos.length, sourceSignature, pages }
    })())

  const runBatchedGitHub = async (
    stream: TaskStream,
    streamKey: string,
    batchIndex: number,
    startedEpoch: number
  ): Promise<string> => {
    let resolvedSignature = ''
    const index = getRepoIndex()
    const initialSignature = batchSourceSignature ?? (index ? getRepoSignature(index) : undefined)
    const inFlightSource = beginStreamInFlightSource(input.queryClient, streamKey, initialSignature)
    batchInFlightSources.set(batchIndex, inFlightSource)
    try {
      const snapshot = await readTaskList(
        input.queryClient,
        { hostId: input.hostId, client: input.client },
        stream.params,
        async (signal) => {
          const stale = () =>
            signal.aborted ||
            input.getInvalidationEpoch('github', undefined, streamKey) !== startedEpoch
          if (stale()) {
            throw new Error('Aborted')
          }
          // Single-use per stream: a retry or refetch runs fresh instead of replaying a prior batch pass.
          if (consumedStreams.has(batchIndex)) {
            const repos = await loadRepos()
            resolvedSignature = hostedReposSignature(repos)
            inFlightSource.setSource(resolvedSignature)
            if (repos.length === 0) {
              if (stale()) {
                throw new Error('Aborted')
              }
              recordStreamSnapshotSource(input.queryClient, streamKey, resolvedSignature)
              return { items: [] }
            }
            const page = await input.fetchGitHubItemsPage(input.client, repos, 0, () => !stale(), {
              ...(input.wakeWslDistro ? { wakeWslDistro: input.wakeWslDistro } : {}),
              query: stream.query
            })
            if (stale()) {
              throw new Error('Aborted')
            }
            const nextSnapshot = githubPageToTaskListSnapshot(page, repos.length)
            recordStreamSnapshotSource(input.queryClient, streamKey, resolvedSignature)
            return nextSnapshot
          }
          consumedStreams.add(batchIndex)
          const onAbort = () => abortedStreams.add(batchIndex)
          signal.addEventListener('abort', onAbort, { once: true })
          try {
            const { repoCount, sourceSignature, pages } = await startBatch()
            resolvedSignature = sourceSignature
            // Never cache a pre-mutation or aborted batch pass across sibling streams.
            if (stale()) {
              throw new Error('Aborted')
            }
            const nextSnapshot =
              repoCount === 0
                ? { items: [] }
                : githubPageToTaskListSnapshot(pages[batchIndex]!, repoCount)
            // Record before returning so QueryCache commit and snapshot source cannot skew across notifyManager.schedule.
            recordStreamSnapshotSource(input.queryClient, streamKey, resolvedSignature)
            return nextSnapshot
          } finally {
            signal.removeEventListener('abort', onAbort)
          }
        },
        taskStreamQuery
      )
      return taskListSnapshotFailure(snapshot)
    } catch (err) {
      return streamFailure(stream.provider, err)
    } finally {
      batchInFlightSources.delete(batchIndex)
      inFlightSource.clear()
    }
  }

  return entries.map((entry) => {
    const { provider, gitlabView, params } = entry.stream
    const batchIndex = batchIndexByKey.get(entry.key)
    const startedEpoch = input.getInvalidationEpoch(provider, gitlabView, entry.key)
    return {
      key: entry.key,
      provider,
      gitlabView,
      failureScope: {
        provider,
        gitlabView,
        ...(typeof params.repos === 'string' ? { repoKey: params.repos } : {}),
        ...(typeof params.inboxSource === 'string' ? { inboxSource: params.inboxSource } : {})
      },
      startedEpoch,
      skip: entry.skip,
      start: () =>
        entry.out ??
        (batchIndex !== undefined
          ? runBatchedGitHub(entry.stream, entry.key, batchIndex, startedEpoch)
          : input.readStream(entry.stream))
    }
  })
}
