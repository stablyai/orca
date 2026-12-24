// Perf contract for STA-32758 (#77647): opening or refreshing mobile Tasks "For you" must issue one
// GitHub list RPC per project (not three) and cap concurrent in-flight GitHub list RPCs at 4 across
// both batch-capable hosts and older desktops falling back to github.listWorkItems.
import { hashKey, QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { useRef, useState } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  countIo,
  expectIoAtScale
} from '../../../../src/shared/testing/operation-count.test-support'
import type * as HostQueryPersistence from '../../query/host-query-persistence'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { RpcResponse } from '../../transport/rpc/rpc-wire-types'
import type { RepoSummary } from '../mobile-tasks-provider-detail-types'
import type { TaskItem } from '../mobile-tasks-project-workspace-types'
import {
  createServerRepoListDiffer,
  hostedReposSignature,
  parseTaskRepoKey
} from '../repositories/hosted-repo-selection'
import { taskListKey, taskStreamKey } from '../screen-state/task-query-storage'
import { diffCachedHostedQueries, staleCachedHostedQueries } from './hosted-stream-cache-diff'
import { planStreamReads } from './task-stream-batch-read'
import { readStreamSnapshotSource, recordStreamSnapshotSource } from './stream-snapshot-sources'
import type { TaskStream } from './task-streams'
import { useMobileTasksProviderLoadActions } from './use-mobile-tasks-provider-load-actions'
import { useTaskStreams, type TaskStreamsModel } from './use-task-streams'

vi.mock('react-native', () => ({}))
vi.mock('../../query/host-query-persistence', async (importOriginal) => {
  const original = await importOriginal<typeof HostQueryPersistence>()
  return {
    ...original,
    restoreStoredHostQueries: async () => {}
  }
})

type RecordedCall = {
  method: string
  params: Record<string, unknown> | undefined
}

function makeRepos(count: number): RepoSummary[] {
  return Array.from({ length: count }, (_, index) => ({
    id: `repo-${index + 1}`,
    displayName: `project-${index + 1}`,
    path: `/work/project-${index + 1}`,
    kind: 'git' as const
  }))
}

function itemForQuery(repoId: string, query: string) {
  if (query.includes('review-requested:@me')) {
    return {
      id: `${repoId}:pr:1`,
      type: 'pr' as const,
      number: 1,
      title: `Review PR for ${repoId}`,
      state: 'open',
      url: `https://github.com/acme/${repoId}/pull/1`,
      labels: [],
      updatedAt: '2026-12-20T00:00:00Z',
      author: 'bob'
    }
  }
  if (query.includes('author:@me')) {
    return {
      id: `${repoId}:pr:2`,
      type: 'pr' as const,
      number: 2,
      title: `My PR for ${repoId}`,
      state: 'open',
      url: `https://github.com/acme/${repoId}/pull/2`,
      labels: [],
      updatedAt: '2026-12-20T00:00:00Z',
      author: 'alice'
    }
  }
  return {
    id: `${repoId}:issue:3`,
    type: 'issue' as const,
    number: 3,
    title: `Assigned issue for ${repoId}`,
    state: 'open',
    url: `https://github.com/acme/${repoId}/issues/3`,
    labels: [],
    updatedAt: '2026-12-20T00:00:00Z',
    author: 'carol'
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function createForYouHarness(options: {
  repoCount: number
  selectedRepoIds?: readonly string[]
  supportsBatch: boolean
  io: ReturnType<typeof countIo>
  queryClient?: QueryClient
  client?: RpcClient
  pending?: (() => void)[]
}) {
  const repos = makeRepos(options.repoCount)
  const sent: RecordedCall[] = []
  const pending = options.pending ?? []
  let inFlight = 0
  let peakInFlight = 0

  const client: RpcClient = options.client ?? {
    sendRequest: async (method, params): Promise<RpcResponse> => {
      const record = isRecord(params) ? params : undefined
      sent.push({ method, params: record })
      inFlight += 1
      peakInFlight = Math.max(peakInFlight, inFlight)
      // Hold each request on a test-driven barrier so concurrent calls overlap deterministically without timers.
      await new Promise<void>((resolve) => {
        pending.push(resolve)
      })
      try {
        const repoParam = typeof record?.repo === 'string' ? record.repo : 'id:unknown'
        const repoId = repoParam.replace(/^id:/, '')
        if (method === 'github.listWorkItemsBatch') {
          if (!options.supportsBatch) {
            return {
              id: String(sent.length),
              ok: false,
              error: {
                code: 'method_not_found',
                message: 'Unknown method: github.listWorkItemsBatch'
              }
            }
          }
          const queries = Array.isArray(record?.queries)
            ? record.queries.filter((q): q is string => typeof q === 'string')
            : []
          return {
            id: String(sent.length),
            ok: true,
            result: {
              results: queries.map((query) => ({ items: [itemForQuery(repoId, query)] }))
            }
          }
        }
        if (method === 'github.listWorkItems') {
          const query = typeof record?.query === 'string' ? record.query : ''
          return {
            id: String(sent.length),
            ok: true,
            result: { items: [itemForQuery(repoId, query)] }
          }
        }
        return { id: String(sent.length), ok: true, result: null }
      } finally {
        inFlight -= 1
      }
    },
    subscribe: () => () => {},
    updateTerminalSubscriptionViewport: () => {},
    getState: () => 'connected',
    getReconnectAttempt: () => 0,
    getLastConnectedAt: () => 0,
    onStateChange: () => () => {},
    notifyForeground: () => {},
    close: () => {}
  }
  if (!options.client) {
    options.io.spy('rpc', client, 'sendRequest')
  }

  const queryClient =
    options.queryClient ?? new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const noop = () => {}
  const initialSelectedIds = options.selectedRepoIds ?? repos.map((repo) => repo.id)
  const selectedLinearTeamIds = new Set<string>()
  const repoListEnsureLoaded = async () => repos
  const jiraConnection = { connected: false, sites: [], selection: null, credentialError: null }
  let latest!: TaskStreamsModel
  let setSelectedRepoIdsState!: (next: Set<string>) => void

  function useHarness() {
    const [items, setItems] = useState<TaskItem[]>([])
    const [selectedRepoIds, setSelectedRepoIds] = useState<Set<string>>(
      () => new Set(initialSelectedIds)
    )
    setSelectedRepoIdsState = setSelectedRepoIds
    const clientRef = useRef<RpcClient | null>(client)
    const defaultLinearTeamSelectionRef = useRef<string[] | null>(null)
    const jiraAccountBindingRef = useRef(null)
    const jiraStatusRequestIdRef = useRef(0)

    const baseInput = {
      appliedQuery: '',
      client,
      clientRef,
      connState: 'connected' as const,
      defaultLinearTeamSelectionRef,
      githubKind: 'all' as const,
      hiddenSources: [] as const,
      hostCapabilities: null,
      hostId: 'host-1',
      items,
      jiraAccountBindingRef,
      jiraConnection,
      jiraStatusRequestIdRef,
      keepSettings: noop,
      linearConnected: false,
      repoListEnsureLoaded,
      repos,
      selectedGitLabTodoRepoId: null,
      selectedLinearTeamIds,
      selectedLinearWorkspaceId: null,
      selectedRepoIds,
      setItems,
      setJiraConnection: noop,
      setLinearConnected: noop,
      setLinearTeams: noop,
      setLinearWorkspaces: noop,
      setSelectedLinearTeamIds: noop,
      setSelectedLinearWorkspaceId: noop,
      taskState: 'open' as const,
      taskStateHydrated: true,
      taskUiReady: true,
      tasksSupported: true,
      tasksView: 'for-you' as const,
      visibleProviders: ['github'] as const
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests supply the slice of ProviderLoadActionsModel read by useMobileTasksProviderLoadActions and useTaskStreams.
    const providerActions = useMobileTasksProviderLoadActions(baseInput as never)
    return useTaskStreams(providerActions)
  }

  function Harness() {
    latest = useHarness()
    return null
  }

  let root: ReactTestRenderer | null = null
  return {
    client,
    queryClient,
    sent,
    pending,
    repos,
    model: () => latest,
    setSelectedRepoIds: (ids: readonly string[]) => {
      act(() => {
        setSelectedRepoIdsState(new Set(ids))
      })
    },
    getPeakInFlight: () => peakInFlight,
    resetMetrics: () => {
      sent.length = 0
      peakInFlight = 0
    },
    mount: () => {
      act(() => {
        root = create(
          <QueryClientProvider client={queryClient}>
            <Harness />
          </QueryClientProvider>
        )
      })
    },
    unmount: () => {
      act(() => root?.unmount())
      root = null
    }
  }
}

async function drainStreams(pending: (() => void)[], model: () => TaskStreamsModel): Promise<void> {
  for (let step = 0; step < 200; step += 1) {
    await act(async () => {
      const batch = pending.splice(0)
      for (const resolve of batch) {
        resolve()
      }
      await vi.advanceTimersByTimeAsync(0)
    })
    if (pending.length === 0 && model().streamsSettled && !model().streamsReading) {
      return
    }
  }
  throw new Error('Timed out draining task streams')
}

async function drainRefresh(
  run: () => Promise<void>,
  pending: (() => void)[],
  expectedSent: number,
  sent: readonly RecordedCall[],
  model: () => TaskStreamsModel
): Promise<void> {
  let promise!: Promise<void>
  act(() => {
    promise = run()
  })
  for (let step = 0; step < 200; step += 1) {
    await act(async () => {
      const batch = pending.splice(0)
      for (const resolve of batch) {
        resolve()
      }
      await vi.advanceTimersByTimeAsync(0)
    })
    if (pending.length === 0 && sent.length === expectedSent && !model().streamsReading) {
      await promise
      return
    }
  }
  throw new Error('Timed out draining refresh')
}

describe('mobile Tasks For you GitHub list RPC budget (STA-32758 / #77647)', () => {
  let activeIo: ReturnType<typeof countIo> | null = null
  const startIo = () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval'] })
    activeIo = countIo()
    return activeIo
  }

  afterEach(() => {
    activeIo?.restore()
    activeIo = null
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('sends one batch RPC per project at N=10 and 10N=100 with peak concurrency 4', async () => {
    const io = startIo()
    const cases = [
      { repoCount: 10, expectedRpc: 10 },
      { repoCount: 100, expectedRpc: 100 }
    ] as const
    for (const { repoCount, expectedRpc } of cases) {
      const harness = createForYouHarness({ repoCount, supportsBatch: true, io })
      try {
        const beforeOpen = io.read()
        harness.mount()
        await drainStreams(harness.pending, harness.model)

        expect(io.delta(beforeOpen), `cold open at N=${repoCount}`).toEqual({
          fs: 0,
          rpc: expectedRpc,
          sql: 0
        })
        expect(harness.getPeakInFlight()).toBe(4)
        expect(harness.sent.every((req) => req.params?.wakeWslDistro === undefined)).toBe(true)

        const bySection = new Map(
          harness.model().streamRows.map((row) => [row.section, row.items.length])
        )
        expect(bySection.get('review')).toBe(repoCount)
        expect(bySection.get('mine')).toBe(repoCount)
        expect(bySection.get('assigned')).toBe(repoCount)

        // Explicit refresh also uses one RPC per project with peak concurrency 4 and wakes WSL.
        harness.resetMetrics()
        const beforeRefresh = io.read()
        await drainRefresh(
          () => harness.model().refreshTaskStreams({ wakeWslDistro: true }),
          harness.pending,
          expectedRpc,
          harness.sent,
          harness.model
        )
        expect(io.delta(beforeRefresh), `refresh at N=${repoCount}`).toEqual({
          fs: 0,
          rpc: expectedRpc,
          sql: 0
        })
        expect(harness.getPeakInFlight()).toBe(4)
        expect(harness.sent.every((req) => req.params?.wakeWslDistro === true)).toBe(true)
      } finally {
        harness.unmount()
        harness.queryClient.clear()
      }
    }
  })

  it('issues zero RPCs when reopening For you within 60s at N=10 and 10N=100', async () => {
    const io = startIo()
    type ReopenState = {
      size: number
      client: RpcClient
      queryClient: QueryClient
      pending: (() => void)[]
      reopen: ReturnType<typeof createForYouHarness> | null
    }
    await expectIoAtScale<ReopenState>(
      async (size) => {
        const first = createForYouHarness({ repoCount: size, supportsBatch: true, io })
        first.mount()
        await drainStreams(first.pending, first.model)
        first.unmount()
        return {
          size,
          client: first.client,
          queryClient: first.queryClient,
          pending: first.pending,
          reopen: null
        }
      },
      async (state) => {
        state.reopen = createForYouHarness({
          repoCount: state.size,
          supportsBatch: true,
          io,
          client: state.client,
          queryClient: state.queryClient,
          pending: state.pending
        })
        state.reopen.mount()
        await drainStreams(state.pending, state.reopen.model)
      },
      {
        n: 10,
        ceiling: { fs: 0, rpc: 0, sql: 0 },
        io,
        cleanup: (state) => {
          state.reopen?.unmount()
          state.queryClient.clear()
        }
      }
    )
  })

  it('issues zero RPCs when reopening For you within 60s after narrowing the project filter at N=10 and 10N=100 (STA-32918)', async () => {
    const io = startIo()
    type FilteredReopenState = {
      repoCount: number
      narrowedIds: string[]
      allIds: string[]
      client: RpcClient
      queryClient: QueryClient
      pending: (() => void)[]
      reopen: ReturnType<typeof createForYouHarness> | null
    }
    await expectIoAtScale<FilteredReopenState>(
      async (size) => {
        const repoCount = size + 1
        const first = createForYouHarness({ repoCount, supportsBatch: true, io })
        const allIds = first.repos.map((repo) => repo.id)
        const narrowedIds = allIds.slice(1)
        first.mount()
        await drainStreams(first.pending, first.model)
        first.setSelectedRepoIds(narrowedIds)
        await drainStreams(first.pending, first.model)
        first.unmount()
        return {
          repoCount,
          narrowedIds,
          allIds,
          client: first.client,
          queryClient: first.queryClient,
          pending: first.pending,
          reopen: null
        }
      },
      async (state) => {
        state.reopen = createForYouHarness({
          repoCount: state.repoCount,
          selectedRepoIds: state.narrowedIds,
          supportsBatch: true,
          io,
          client: state.client,
          queryClient: state.queryClient,
          pending: state.pending
        })
        state.reopen.mount()
        await drainStreams(state.pending, state.reopen.model)
        // Switching back to the wider cached filter within 60s must also stay at 0 RPCs.
        state.reopen.setSelectedRepoIds(state.allIds)
        await drainStreams(state.pending, state.reopen.model)
      },
      {
        n: 10,
        ceiling: { fs: 0, rpc: 0, sql: 0 },
        io,
        cleanup: (state) => {
          state.reopen?.unmount()
          state.queryClient.clear()
        }
      }
    )
  })

  it('falls back to github.listWorkItems on older desktops with exact probe count and peak concurrency 4', async () => {
    const io = startIo()
    const harness = createForYouHarness({ repoCount: 10, supportsBatch: false, io })
    try {
      const beforeOpen = io.read()
      harness.mount()
      await drainStreams(harness.pending, harness.model)

      // 4 initial parallel batch probes (refused with method_not_found) + 30 legacy single-query RPCs.
      expect(io.delta(beforeOpen)).toEqual({ fs: 0, rpc: 34, sql: 0 })
      expect(harness.sent.filter((req) => req.method === 'github.listWorkItemsBatch')).toHaveLength(
        4
      )
      expect(harness.sent.filter((req) => req.method === 'github.listWorkItems')).toHaveLength(30)
      expect(harness.getPeakInFlight()).toBe(4)

      const bySection = new Map(
        harness.model().streamRows.map((row) => [row.section, row.items.length])
      )
      expect(bySection.get('review')).toBe(10)
      expect(bySection.get('mine')).toBe(10)
      expect(bySection.get('assigned')).toBe(10)

      // Subsequent refresh skips batch probing on the same client and stays capped at 4 concurrent.
      harness.resetMetrics()
      const beforeRefresh = io.read()
      await drainRefresh(
        () => harness.model().refreshTaskStreams({}),
        harness.pending,
        30,
        harness.sent,
        harness.model
      )
      expect(io.delta(beforeRefresh)).toEqual({ fs: 0, rpc: 30, sql: 0 })
      expect(harness.sent.filter((req) => req.method === 'github.listWorkItemsBatch')).toHaveLength(
        0
      )
      expect(harness.getPeakInFlight()).toBe(4)
    } finally {
      harness.unmount()
      harness.queryClient.clear()
    }
  })

  const trackProjectIdReads = (baseRepos: readonly RepoSummary[]) => {
    let reads = 0
    const repos = baseRepos.map((repo) => {
      const tracked = { ...repo }
      const repoId = repo.id
      Object.defineProperty(tracked, 'id', {
        enumerable: true,
        get: () => {
          reads += 1
          return repoId
        }
      })
      return tracked
    })
    return {
      repos,
      readCount: () => reads,
      reset: () => {
        reads = 0
      }
    }
  }

  it('scans projects linearly O(P + L) instead of O(P * L) across 20 saved GitHub lists x 200 projects on open/reconnect (STA-32969)', () => {
    const projectCount = 200
    const savedListCount = 20
    const baseRepos = makeRepos(projectCount)
    const tracked = trackProjectIdReads(baseRepos)
    const instrumentedRepos = tracked.repos

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    try {
      for (let index = 0; index < savedListCount; index += 1) {
        const repo = baseRepos[index]!
        const key = taskListKey('host-1', {
          provider: 'github',
          kind: 'issues',
          query: `is:issue is:open label:list-${index}`,
          repos: repo.id
        })
        queryClient.setQueryData(key, { items: [] })
        recordStreamSnapshotSource(queryClient, hashKey(key), hostedReposSignature([repo]))
      }

      tracked.reset()
      const stale = staleCachedHostedQueries({
        queryClient,
        hostId: 'host-1',
        repos: instrumentedRepos,
        readSnapshotSource: readStreamSnapshotSource
      })

      expect(stale.resetStreamHashes.size).toBe(0)
      expect(stale.resetListHashes.size).toBe(0)
      // Single pass over P=200 repos + O(1) lookup per L=20 saved lists (240 vs 12,040 before fix).
      expect(tracked.readCount()).toBeLessThanOrEqual(projectCount * 2 + savedListCount * 4)

      // Live server-repo diff across the same 20 saved lists x 200 projects must also scale as O(P + L).
      const lateServerRepo: RepoSummary = {
        id: 'server-late',
        displayName: 'server-late',
        path: '/srv/late',
        kind: 'git',
        executionHostId: 'runtime:late'
      }
      tracked.reset()
      const differ = createServerRepoListDiffer({
        repos: [...instrumentedRepos, lateServerRepo],
        previousServerRepos: [],
        nextServerRepos: [lateServerRepo]
      })
      const diff = diffCachedHostedQueries({
        queryClient,
        hostId: 'host-1',
        nextIndex: differ.nextIndex,
        readSnapshotSource: readStreamSnapshotSource,
        diffForRepoKey: (repoKey) => differ.diffSelection(parseTaskRepoKey(repoKey)),
        diffForInbox: (inboxSource) => differ.diffSelection(new Set(), inboxSource || null)
      })
      expect(diff.resetStreamHashes.size).toBe(0)
      expect(diff.resetListHashes.size).toBe(0)
      expect(tracked.readCount()).toBeLessThanOrEqual(projectCount * 4 + savedListCount * 4)

      // Unfiltered (all-project) saved lists also reuse the precomputed index in O(P + L).
      const allSig = hostedReposSignature(baseRepos)
      for (let index = 0; index < savedListCount; index += 1) {
        const key = taskListKey('host-1', {
          provider: 'github',
          kind: 'issues',
          query: `is:issue is:open label:all-${index}`,
          repos: ''
        })
        queryClient.setQueryData(key, { items: [] })
        recordStreamSnapshotSource(queryClient, hashKey(key), allSig)
      }
      tracked.reset()
      const staleWithAll = staleCachedHostedQueries({
        queryClient,
        hostId: 'host-1',
        repos: instrumentedRepos,
        readSnapshotSource: readStreamSnapshotSource
      })
      expect(staleWithAll.resetListHashes.size).toBe(0)
      expect(tracked.readCount()).toBeLessThanOrEqual(projectCount * 4 + savedListCount * 4)
    } finally {
      queryClient.clear()
    }
  })

  it('memoizes recorded-vs-next signature comparisons to O(P + L) across 20 saved lists x 200 projects on server connect and disconnect (STA-33047)', () => {
    const projectCount = 200
    const savedListCount = 20
    const baseRepos = makeRepos(projectCount)
    const serverRepo: RepoSummary = {
      id: 'server-b',
      displayName: 'server-b',
      path: '/srv/b',
      kind: 'git',
      executionHostId: 'runtime:srv-b'
    }
    const baseSig = hostedReposSignature(baseRepos)
    const withServerRepos = [...baseRepos, serverRepo]
    const withServerSig = hostedReposSignature(withServerRepos)
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const countSplitTokens = <T,>(run: () => T): { result: T; tokens: number } => {
      let tokens = 0
      const originalSplit = String.prototype.split
      const spy = vi.spyOn(String.prototype, 'split').mockImplementation(function (
        this: string,
        ...args: Parameters<typeof originalSplit>
      ) {
        const parts = originalSplit.apply(this, args)
        if (Object.is(args[0], '\n') && parts.length > 1) {
          tokens += parts.length
        }
        return parts
      })
      try {
        return { result: run(), tokens }
      } finally {
        spy.mockRestore()
      }
    }
    const runDiff = (
      repos: readonly RepoSummary[],
      previousServerRepos: readonly RepoSummary[],
      nextServerRepos: readonly RepoSummary[]
    ) => {
      const differ = createServerRepoListDiffer({ repos, previousServerRepos, nextServerRepos })
      return countSplitTokens(() =>
        diffCachedHostedQueries({
          queryClient,
          hostId: 'host-1',
          nextIndex: differ.nextIndex,
          readSnapshotSource: readStreamSnapshotSource,
          diffForRepoKey: (repoKey) => differ.diffSelection(parseTaskRepoKey(repoKey)),
          diffForInbox: (inboxSource) => differ.diffSelection(new Set(), inboxSource || null)
        })
      )
    }
    try {
      for (let i = 0; i < savedListCount; i += 1) {
        const key = taskStreamKey('host-1', {
          provider: 'github',
          query: `label:s-${i}`,
          repos: ''
        })
        queryClient.setQueryData(key, { items: [] })
        recordStreamSnapshotSource(queryClient, hashKey(key), baseSig)
      }
      const connected = runDiff(withServerRepos, [], [serverRepo])
      expect(connected.result.invalidateStreamHashes.size).toBe(savedListCount)
      expect(connected.result.resetStreamHashes.size).toBe(0)
      // 1 comparison (~401 split tokens), NOT 20 comparisons (~8,020 tokens).
      expect(connected.tokens).toBeLessThanOrEqual(projectCount * 4)

      for (let i = 0; i < savedListCount; i += 1) {
        const key = taskStreamKey('host-1', {
          provider: 'github',
          query: `label:s-${i}`,
          repos: ''
        })
        recordStreamSnapshotSource(queryClient, hashKey(key), withServerSig)
      }
      const disconnected = runDiff(baseRepos, [serverRepo], [])
      expect(disconnected.result.resetStreamHashes.size).toBe(savedListCount)
      expect(disconnected.tokens).toBeLessThanOrEqual(projectCount * 4)

      const stale = countSplitTokens(() =>
        staleCachedHostedQueries({
          queryClient,
          hostId: 'host-1',
          repos: baseRepos,
          readSnapshotSource: readStreamSnapshotSource
        })
      )
      expect(stale.result.resetStreamHashes.size).toBe(savedListCount)
      expect(stale.tokens).toBeLessThanOrEqual(projectCount * 4)

      // 20 saved lists with 20 distinct widened missing filters also compare once O(P + L).
      queryClient.clear()
      for (let i = 0; i < savedListCount; i += 1) {
        const key = taskListKey('host-1', {
          provider: 'github',
          kind: 'issues',
          query: `label:w-${i}`,
          repos: `missing-repo-${i}`
        })
        queryClient.setQueryData(key, { items: [] })
        recordStreamSnapshotSource(queryClient, hashKey(key), withServerSig)
      }
      const widened = runDiff(baseRepos, [serverRepo], [])
      expect(widened.result.resetListHashes.size).toBe(savedListCount)
      expect(widened.tokens).toBeLessThanOrEqual(projectCount * 4)

      const widenedStale = countSplitTokens(() =>
        staleCachedHostedQueries({
          queryClient,
          hostId: 'host-1',
          repos: baseRepos,
          readSnapshotSource: readStreamSnapshotSource
        })
      )
      expect(widenedStale.result.resetListHashes.size).toBe(savedListCount)
      expect(widenedStale.tokens).toBeLessThanOrEqual(projectCount * 4)
    } finally {
      queryClient.clear()
    }
  })

  it('performs zero repo scans or sorts in planStreamReads for Linear and Jira streams with 200 projects (STA-33046)', () => {
    const tracked = trackProjectIdReads(makeRepos(200))
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const dummyClient: RpcClient = {
      sendRequest: async () => ({ id: '1', ok: true, result: null }),
      subscribe: () => () => {},
      updateTerminalSubscriptionViewport: () => {},
      getState: () => 'connected',
      getReconnectAttempt: () => 0,
      getLastConnectedAt: () => 0,
      onStateChange: () => () => {},
      notifyForeground: () => {},
      close: () => {}
    }
    const nonHostedStreams: TaskStream[] = [
      {
        provider: 'linear',
        query: 'search term',
        linearFilter: 'all',
        params: { provider: 'linear', filter: 'all', query: 'search term' }
      },
      {
        provider: 'jira',
        query: 'search term',
        jiraFilter: 'all',
        params: { provider: 'jira', filter: 'all', query: 'search term' }
      }
    ]
    const plan = () =>
      planStreamReads({
        client: dummyClient,
        hostId: 'host-1',
        queryClient,
        streams: nonHostedStreams,
        reads: new Map(),
        failures: {},
        freshMs: 60_000,
        join: true,
        repoListEnsureLoaded: async () => tracked.repos,
        getCurrentRepos: () => tracked.repos,
        getSelectedRepoIds: () => new Set(),
        fetchGitHubItemsPage: vi.fn(),
        fetchGitHubItemsBatch: vi.fn(),
        readStream: async () => '',
        getInvalidationEpoch: () => 0
      })
    try {
      expect(plan().every((entry) => !entry.skip)).toBe(true)
      expect(tracked.readCount()).toBe(0)

      for (const stream of nonHostedStreams) {
        queryClient.setQueryData(taskStreamKey('host-1', stream.params), { items: [] })
      }
      expect(plan().every((entry) => entry.skip)).toBe(true)
      expect(tracked.readCount()).toBe(0)
    } finally {
      queryClient.clear()
    }
  })
})
