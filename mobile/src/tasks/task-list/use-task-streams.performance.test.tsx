// Perf contract for STA-32758 (#77647): opening or refreshing mobile Tasks "For you" must issue one
// GitHub list RPC per project (not three) and cap concurrent in-flight GitHub list RPCs at 4 across
// both batch-capable hosts and older desktops falling back to github.listWorkItems.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { useRef, useState } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { countIo, expectIoAtScale } from '#shared/testing/operation-count.test-support'
import type * as HostQueryPersistence from '../../query/host-query-persistence'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { RpcResponse } from '../../transport/rpc/rpc-wire-types'
import type { RepoSummary } from '../mobile-tasks-provider-detail-types'
import type { TaskItem } from '../mobile-tasks-project-workspace-types'
import { useMobileTasksProviderLoadActions } from './use-mobile-tasks-provider-load-actions'
import { useTaskStreams, type TaskStreamsModel } from './use-task-streams'
import { bindTrackerAccount, type TrackerAccountBinding } from './tracker-account-host'
import { isRecord } from '#shared/validation/record'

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

function createForYouHarness(options: {
  repoCount: number
  jiraRead?: () => Promise<RpcResponse>
  jiraAccessRefused?: () => boolean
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

  const site = {
    id: 'site',
    siteUrl: 'https://example.test',
    displayName: 'Example',
    email: 'a@example.test'
  }
  const client: RpcClient = options.client ?? {
    sendRequest: async (method, params): Promise<RpcResponse> => {
      const record = isRecord(params) ? params : undefined
      sent.push({ method, params: record })
      if (options.jiraRead) {
        if (method === 'jira.listIssues') {
          return options.jiraRead()
        }
        if (method === 'settings.get') {
          return { id: '1', ok: true, result: { settings: {} } }
        }
        if (method === 'jira.connect') {
          return { id: '2', ok: true, result: { ok: true } }
        }
        if (method === 'jira.status') {
          return {
            id: '3',
            ok: true,
            result: {
              connected: true,
              sites: [{ ...site, accessRefused: options.jiraAccessRefused?.() ?? false }]
            }
          }
        }
      }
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
  const initialJira = options.jiraRead
    ? {
        connected: true,
        sites: [{ ...site, accessRefused: true }],
        selection: site.id,
        credentialError: null
      }
    : { connected: false, sites: [], selection: null, credentialError: null }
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
    const jiraAccountBindingRef = useRef<TrackerAccountBinding | null>(null)
    const [jiraConnection, setJiraConnection] = useState(initialJira)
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
      setJiraConnection,
      setLinearConnected: noop,
      setLinearNeedsReconnect: noop,
      setLinearTeams: noop,
      setLinearWorkspaces: noop,
      setSelectedLinearTeamIds: noop,
      setSelectedLinearWorkspaceId: noop,
      taskState: 'open' as const,
      taskStateHydrated: true,
      taskUiReady: true,
      tasksSupported: true,
      tasksView: 'for-you' as const,
      visibleProviders: ['github', 'jira'] as const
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

describe('mobile Tasks For you list RPC budget (STA-32758 / #77647)', () => {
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

  // STA-44092: a saved login replaces a pending or fresh list for the very same Jira site.
  it.each(['pending', 'fresh'])(
    'reads Jira once after replacing a token with a %s list',
    async (state) => {
      const old = Promise.withResolvers<RpcResponse>()
      const issue = {
        id: '1',
        key: 'EX-1',
        title: 'New issue',
        url: 'https://example.test/browse/EX-1',
        createdAt: '',
        updatedAt: '',
        project: { id: '1', name: 'Example', key: 'EX' },
        issueType: { id: '1', name: 'Task' },
        labels: [],
        status: { id: '1', name: 'Open', categoryKey: 'new', categoryName: 'Open' }
      }
      const harness = createForYouHarness({
        repoCount: 1,
        supportsBatch: true,
        io: startIo(),
        jiraRead: vi
          .fn<() => Promise<RpcResponse>>()
          .mockReturnValueOnce(old.promise)
          .mockResolvedValue({ id: 'new', ok: true, result: [issue] })
      })
      try {
        harness.mount()
        if (state === 'fresh') {
          old.resolve({ id: 'old', ok: true, result: [] })
          await drainStreams(harness.pending, harness.model)
        } else {
          await act(async () => {
            await vi.advanceTimersByTimeAsync(0)
          })
        }
        const model = harness.model()
        model.jiraAccountBindingRef.current = {
          ...bindTrackerAccount(harness.client, [], 'host-1'),
          openingSelection: null
        }
        harness.resetMetrics()
        await act(async () => {
          await model.connectJiraAccount({
            siteUrl: 'https://example.test',
            email: 'a@example.test',
            apiToken: 'replacement'
          })
        })
        old.resolve({
          id: 'old',
          ok: false,
          error: { code: 'forbidden', message: 'Old login refused' }
        })
        await drainStreams(harness.pending, harness.model)
        expect(harness.model().streamNotice).toBe('')
        expect(
          harness
            .model()
            .streamRows.find((row) => row.provider === 'jira')
            ?.items.map((item) => item.title)
        ).toEqual(['New issue'])
        expect(
          harness.sent.map(({ method }) => method).filter((method) => method.includes('.list'))
        ).toEqual(['jira.listIssues'])
      } finally {
        harness.unmount()
        harness.queryClient.clear()
      }
    }
  )

  it('reads Jira again when access recovers after a failed post-save read', async () => {
    let accessRefused = true
    const harness = createForYouHarness({
      repoCount: 1,
      supportsBatch: true,
      io: startIo(),
      jiraAccessRefused: () => accessRefused,
      jiraRead: vi
        .fn<() => Promise<RpcResponse>>()
        .mockResolvedValueOnce({ id: 'old', ok: true, result: [] })
        .mockResolvedValueOnce({
          id: 'saved',
          ok: false,
          error: { code: 'forbidden', message: 'Jira access refused' }
        })
        .mockResolvedValue({ id: 'recovered', ok: true, result: [] })
    })
    try {
      harness.mount()
      await drainStreams(harness.pending, harness.model)
      const model = harness.model()
      model.jiraAccountBindingRef.current = {
        ...bindTrackerAccount(harness.client, [], 'host-1'),
        openingSelection: null
      }
      await act(async () => {
        await model.connectJiraAccount({
          siteUrl: 'https://example.test',
          email: 'a@example.test',
          apiToken: 'replacement'
        })
      })
      await drainStreams(harness.pending, harness.model)
      expect(harness.model().streamNotice).toBe('Jira access refused')

      harness.resetMetrics()
      accessRefused = false
      await act(async () => {
        await harness.model().refreshJiraConnection()
      })
      await drainStreams(harness.pending, harness.model)
      expect(harness.model().streamNotice).toBe('')
      expect(
        harness.sent.map(({ method }) => method).filter((method) => method.includes('.list'))
      ).toEqual(['jira.listIssues'])
    } finally {
      harness.unmount()
      harness.queryClient.clear()
    }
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
})
