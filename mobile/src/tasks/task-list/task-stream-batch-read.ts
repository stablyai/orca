import { hashKey, type QueryClient } from '@tanstack/react-query'
import { GITHUB_WORK_ITEMS_BATCH_MAX } from '../../../../src/shared/github/work-items/work-item-types'
import type { TaskProvider } from '../../../../src/shared/work-items/task-providers'
import { translate } from '../../i18n/mobile-i18n'
import { holdsRestoredHostQueryData } from '../../query/host-query-persistence'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { RepoSummary } from '../mobile-tasks-provider-detail-types'
import type { GitLabView } from '../mobile-tasks-view-state-types'
import {
  hasDroppedHostedRepo,
  hostedReposSignature,
  isWideningFromRecordedSelection,
  listTaskSourceRepos,
  reconcileRepoSelection,
  taskStreamSourceSignature
} from '../repositories/hosted-repo-selection'
import { buildPartialRepositoryNotice } from '../repositories/mobile-tasks-repository-presentation'
import { readTaskList, taskStreamQuery, type TaskListSnapshot } from '../screen-state/task-queries'
import { taskStreamKey } from '../screen-state/task-query-storage'
import type { GitHubItemsPageResult, TasksWslWake } from './github-work-item-list-fetch'
import { readStreamSnapshotSource, recordStreamSnapshotSource } from './task-stream-cache-sync'
import { streamFailure } from './task-stream-failures'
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
  getSelectedGitLabTodoRepoId?: () => string | null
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
  repoKey?: string
  inboxSource?: string
  startedEpoch: number
  skip: boolean
  start: () => Promise<string>
}

/** Plans each stream read for a tab pass, sharing one batched GitHub repo pass across due GitHub streams. */
export function planStreamReads(input: StreamReadPlanInput): PlannedStreamRead[] {
  const currentRepos = input.getCurrentRepos?.() ?? []
  const selectedRepoIds = input.getSelectedRepoIds()
  const selectedGitLabTodoRepoId = input.getSelectedGitLabTodoRepoId?.() ?? null
  const entries = input.streams.map((stream) => {
    const queryKey = taskStreamKey(input.hostId, stream.params)
    const key = hashKey(queryKey)
    const out = input.join ? input.reads.get(key) : undefined
    const state = input.queryClient.getQueryState(queryKey)
    const readAt = state?.dataUpdatedAt ?? 0
    const recordedSource = readStreamSnapshotSource(input.queryClient, key)
    const hosted = stream.provider === 'github' || stream.provider === 'gitlab'
    const expectedSignature =
      hosted && currentRepos.length > 0
        ? taskStreamSourceSignature(
            currentRepos,
            selectedRepoIds,
            stream.gitlabView === 'todos' ? (stream.gitlabInbox ?? null) : selectedGitLabTodoRepoId,
            stream.gitlabView === 'todos'
          )
        : ''
    const wideningFromSelection =
      hosted &&
      stream.gitlabView !== 'todos' &&
      recordedSource !== undefined &&
      (isWideningFromRecordedSelection(recordedSource, currentRepos, selectedRepoIds) ||
        (selectedRepoIds.size > 0 &&
          reconcileRepoSelection(currentRepos, [...selectedRepoIds]).size === 0 &&
          !hasDroppedHostedRepo(recordedSource, expectedSignature)))
    const sourceMatches =
      !hosted ||
      currentRepos.length === 0 ||
      recordedSource === undefined ||
      wideningFromSelection ||
      recordedSource === expectedSignature
    const fresh =
      !state?.isInvalidated &&
      !holdsRestoredHostQueryData(input.queryClient, key) &&
      sourceMatches &&
      Date.now() - readAt < input.freshMs &&
      !input.failures[key]
    return { stream, key, out, skip: Boolean(input.join && !out && fresh) }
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
            if (repos.length === 0) {
              return { items: [] }
            }
            const page = await input.fetchGitHubItemsPage(input.client, repos, 0, () => !stale(), {
              ...(input.wakeWslDistro ? { wakeWslDistro: input.wakeWslDistro } : {}),
              query: stream.query
            })
            if (stale()) {
              throw new Error('Aborted')
            }
            return githubPageToTaskListSnapshot(page, repos.length)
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
            return repoCount === 0
              ? { items: [] }
              : githubPageToTaskListSnapshot(pages[batchIndex]!, repoCount)
          } finally {
            signal.removeEventListener('abort', onAbort)
          }
        },
        taskStreamQuery
      )
      if (input.getInvalidationEpoch('github', undefined, streamKey) === startedEpoch) {
        recordStreamSnapshotSource(input.queryClient, streamKey, resolvedSignature)
      }
      return taskListSnapshotFailure(snapshot)
    } catch (err) {
      return streamFailure(stream.provider, err)
    }
  }

  return entries.map((entry) => {
    const batchIndex = batchIndexByKey.get(entry.key)
    const startedEpoch = input.getInvalidationEpoch(
      entry.stream.provider,
      entry.stream.gitlabView,
      entry.key
    )
    const repoKey =
      typeof entry.stream.params.repos === 'string' ? entry.stream.params.repos : undefined
    const inboxSource =
      typeof entry.stream.params.inboxSource === 'string'
        ? entry.stream.params.inboxSource
        : undefined
    return {
      key: entry.key,
      provider: entry.stream.provider,
      gitlabView: entry.stream.gitlabView,
      ...(repoKey !== undefined ? { repoKey } : {}),
      ...(inboxSource !== undefined ? { inboxSource } : {}),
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
