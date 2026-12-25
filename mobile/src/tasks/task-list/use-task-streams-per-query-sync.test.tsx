import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { useEffect, useMemo, useRef, useState } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { TaskProvider } from '../../../../src/shared/work-items/task-providers'
import type { OrcaQueryStoreBackend } from '../../device-store/query-storage'
import { createHostQueryPersistence } from '../../query/host-query-persistence'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { RpcResponse } from '../../transport/rpc/rpc-wire-types'
import type { RepoSummary } from '../mobile-tasks-provider-detail-types'
import type { TaskItem } from '../mobile-tasks-project-workspace-types'
import { reconcileRepoSelection } from '../repositories/hosted-repo-selection'
import { taskListKey } from '../screen-state/task-query-storage'
import { readStreamInFlightSource } from './stream-snapshot-sources'
import type { TasksTab } from './task-view'
import { useMobileTasksProviderLoadActions } from './use-mobile-tasks-provider-load-actions'
import { useMobileTasksTaskListLoading } from './use-mobile-tasks-task-list-loading'
import { useTaskStreams, type TaskStreamsModel } from './use-task-streams'

vi.mock('react-native', () => ({}))

type RecordedCall = { method: string; params: Record<string, unknown> | undefined }
const NOOP = () => {}
const UPDATED = '2026-12-20T00:00:00Z'
const LOCAL_A: RepoSummary = { id: 'local-1', displayName: 'app', path: '/a', kind: 'git' }
const LOCAL_B: RepoSummary = { id: 'local-2', displayName: 'docs', path: '/b', kind: 'git' }
const SRV_1: RepoSummary = {
  id: 'server-1',
  displayName: 'srv-1',
  path: '/s1',
  kind: 'git',
  executionHostId: 'runtime:srv-1'
}
const SRV_2: RepoSummary = {
  id: 'server-2',
  displayName: 'srv-2',
  path: '/s2',
  kind: 'git',
  executionHostId: 'runtime:srv-2'
}
const BASE_STUBS = Object.assign(
  {
    connState: 'connected',
    githubMode: 'items',
    gitlabMissing: false,
    hiddenSources: [],
    hostCapabilities: null,
    hostId: 'host-1',
    jiraConnection: { connected: false, sites: [], selection: null, credentialError: null },
    linearConnected: false,
    linearFilter: 'all',
    linearOrderBy: 'updated',
    provider: 'github',
    selectedLinearWorkspaceId: null,
    taskState: 'open',
    taskStateHydrated: true,
    taskUiReady: true,
    tasksSupported: true
  },
  Object.fromEntries(
    'keepSettings resetGitHubItemsState setError setGithubCountedTotalPages setGithubPages setGithubRepoSources setGithubSourceErrors setGithubSourceFallbacks setJiraConnection setLinearConnected setLinearTeams setLinearWorkspaces setRefreshing setSelectedLinearTeamIds setSelectedLinearWorkspaceId'
      .split(' ')
      .map((k) => [k, NOOP])
  )
)

function createMemoryStore(hostId: string) {
  const rows = new Map<string, string>()
  const backend: OrcaQueryStoreBackend = {
    hostId,
    read: async (keys) => ({ status: 'ok', values: keys.map((k) => rows.get(k) ?? null) }),
    write: async (ops) => {
      for (const op of ops) {
        if (op.value === null) {
          rows.delete(op.key)
        } else {
          rows.set(op.key, op.value)
        }
      }
      return { written: true }
    }
  }
  return { backend, rows }
}

function makeGitHubItem(repoId: string, query: string) {
  const [type, number, label] = query.includes('review-requested:@me')
    ? (['pr', 1, 'Review PR'] as const)
    : query.includes('author:@me')
      ? (['pr', 2, 'My PR'] as const)
      : (['issue', 3, 'Assigned issue'] as const)
  return {
    id: `${repoId}:${type}:${number}`,
    type,
    number,
    title: `${label} on ${repoId}`,
    state: 'open',
    url: `https://github.com/acme/${repoId}/${type}/${number}`,
    labels: [],
    updatedAt: UPDATED,
    author: 'alice'
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function createSyncClient(
  sent: RecordedCall[],
  hold?: { repoIds: Set<string>; resolvers: (() => void)[] }
): RpcClient {
  const ok = (result: unknown): RpcResponse => ({ id: String(sent.length), ok: true, result })
  return {
    sendRequest: async (method, params) => {
      const record = isRecord(params) ? params : undefined
      sent.push({ method, params: record })
      const repoId = typeof record?.repo === 'string' ? record.repo.replace(/^id:/, '') : ''
      if (
        hold?.repoIds.has(repoId) &&
        (method === 'github.listWorkItemsBatch' ||
          method === 'github.listWorkItems' ||
          method === 'gitlab.listWorkItems')
      ) {
        await new Promise<void>((resolve) => hold.resolvers.push(resolve))
      }
      if (method === 'github.listWorkItemsBatch') {
        const queries = Array.isArray(record?.queries)
          ? record.queries.filter((q): q is string => typeof q === 'string')
          : []
        return ok({ results: queries.map((q) => ({ items: [makeGitHubItem(repoId, q)] })) })
      }
      if (method === 'github.listWorkItems') {
        return ok({
          items: [makeGitHubItem(repoId, typeof record?.query === 'string' ? record.query : '')]
        })
      }
      if (method === 'github.countWorkItems') {
        return ok(1)
      }
      if (method === 'gitlab.listWorkItems') {
        return ok({
          items: [
            {
              id: `${repoId}:gl:1`,
              type: 'issue',
              number: 1,
              title: `GitLab issue on ${repoId}`,
              state: 'opened',
              url: `https://gitlab.com/acme/${repoId}/-/issues/1`,
              labels: [],
              updatedAt: UPDATED,
              author: 'alice'
            }
          ]
        })
      }
      if (method === 'gitlab.todos') {
        return ok([
          {
            id: 1,
            actionName: 'assigned',
            targetType: 'Issue',
            targetIid: 1,
            targetTitle: `GitLab todo on ${repoId}`,
            targetUrl: `https://gitlab.com/acme/${repoId}/-/issues/1`,
            projectPath: `acme/${repoId}`,
            updatedAt: UPDATED
          }
        ])
      }
      return ok(null)
    },
    subscribe: () => NOOP,
    updateTerminalSubscriptionViewport: NOOP,
    getState: () => 'connected',
    getReconnectAttempt: () => 0,
    getLastConnectedAt: () => 0,
    onStateChange: () => NOOP,
    notifyForeground: NOOP,
    close: NOOP
  }
}

function mountHarness(options: {
  selectedRepoIds: readonly string[]
  selectedGitLabTodoRepoId?: string | null
  visibleProviders: readonly TaskProvider[]
  initialTab?: TasksTab
  initialDesktopRepos?: readonly RepoSummary[]
  initialServerRepos?: readonly RepoSummary[]
  queryClient: QueryClient
  store: ReturnType<typeof createMemoryStore>
}) {
  const sent: RecordedCall[] = []
  const hold: { repoIds: Set<string>; resolvers: (() => void)[] } = {
    repoIds: new Set<string>(),
    resolvers: []
  }
  const desktopRepos = [...(options.initialDesktopRepos ?? [LOCAL_A, LOCAL_B])]
  let currentServerRepos = [...(options.initialServerRepos ?? [])]
  const client = createSyncClient(sent, hold)
  const persistence = createHostQueryPersistence(options.queryClient, options.store.backend)
  const selectedLinearTeamIds = new Set<string>()
  const repoListEnsureLoaded = async () => [...desktopRepos, ...currentServerRepos]
  const s: {
    setServerRepos: (n: RepoSummary[]) => void
    setSelectedRepoIds: (n: Set<string>) => void
    setTodoRepoId: (n: string | null) => void
    setTab: (t: TasksTab) => void
    streams: TaskStreamsModel | null
    loading: boolean
    items: TaskItem[]
  } = {
    setServerRepos: NOOP,
    setSelectedRepoIds: NOOP,
    setTodoRepoId: NOOP,
    setTab: NOOP,
    streams: null,
    loading: false,
    items: []
  }

  function Harness() {
    const [tasksView, setTasksView] = useState<TasksTab>(options.initialTab ?? 'for-you')
    const [serverRepoList, setServerRepoList] = useState<RepoSummary[]>(() => [
      ...(options.initialServerRepos ?? [])
    ])
    const [selectedRepoIds, setSelectedRepoIds] = useState<Set<string>>(
      () => new Set(options.selectedRepoIds)
    )
    const [selectedGitLabTodoRepoId, setSelectedGitLabTodoRepoId] = useState<string | null>(
      options.selectedGitLabTodoRepoId ?? null
    )
    const [items, setItems] = useState<TaskItem[]>([])
    const [loading, setLoading] = useState(false)
    const [, setSettled] = useState(false)
    Object.assign(s, {
      setServerRepos: setServerRepoList,
      setSelectedRepoIds,
      setTodoRepoId: setSelectedGitLabTodoRepoId,
      setTab: setTasksView,
      loading,
      items
    })
    const repos = useMemo(
      () => (serverRepoList.length === 0 ? desktopRepos : [...desktopRepos, ...serverRepoList]),
      [serverRepoList]
    )
    const effectiveKey = [...reconcileRepoSelection(repos, [...selectedRepoIds])].sort().join('\n')
    const effectiveRepoIds = useMemo(
      (): ReadonlySet<string> => new Set(effectiveKey ? effectiveKey.split('\n') : []),
      [effectiveKey]
    )
    const clientRef = useRef<RpcClient | null>(client)
    const loadGenerationRef = useRef(0)
    const defaultLinearTeamSelectionRef = useRef<string[] | null>(null)
    const jiraAccountBindingRef = useRef(null)
    const jiraStatusRequestIdRef = useRef(0)
    const githubKind = tasksView === 'prs' ? ('prs' as const) : ('issues' as const)
    const appliedQuery =
      tasksView === 'for-you' ? '' : `is:${githubKind === 'prs' ? 'pr' : 'issue'} is:open`
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests wire real task-stream and list-loading stages with a minimal screen-state stub.
    const providerActions = useMobileTasksProviderLoadActions({
      ...BASE_STUBS,
      appliedQuery,
      client,
      clientRef,
      defaultLinearTeamSelectionRef,
      effectiveRepoIds,
      githubKind,
      items,
      jiraAccountBindingRef,
      jiraStatusRequestIdRef,
      loadGenerationRef,
      repoListEnsureLoaded,
      repos,
      selectedGitLabTodoRepoId,
      selectedLinearTeamIds,
      selectedRepoIds,
      serverRepoList,
      setItems,
      setLoading,
      setTaskListSettled: setSettled,
      tasksView,
      visibleProviders: options.visibleProviders
    } as never)
    const taskStreams = useTaskStreams(providerActions)
    const listLoading = useMobileTasksTaskListLoading(taskStreams)
    useEffect(() => {
      void listLoading.loadTasks()
    }, [listLoading.loadTasks])
    s.streams = taskStreams
    return null
  }

  let root: ReactTestRenderer | null = null
  act(() => {
    root = create(
      <QueryClientProvider client={options.queryClient}>
        <Harness />
      </QueryClientProvider>
    )
  })
  return {
    sent,
    items: () => s.items,
    titles: () =>
      (s.streams?.streamRows ?? []).flatMap((row) => row.items.map((item) => item.title)),
    connect: (next: RepoSummary[]) => {
      currentServerRepos = next
      act(() => s.setServerRepos(next))
    },
    setRepos: (next: readonly string[]) => {
      act(() => s.setSelectedRepoIds(new Set(next)))
    },
    setTodo: (next: string | null) => {
      act(() => s.setTodoRepoId(next))
    },
    setTab: (tab: TasksTab) => {
      act(() => s.setTab(tab))
    },
    holdRepos: (repoIds: readonly string[]) => {
      hold.repoIds = new Set(repoIds)
    },
    releaseHeld: async () => {
      hold.repoIds.clear()
      await act(async () => {
        for (const resolve of hold.resolvers.splice(0)) {
          resolve()
        }
        await vi.advanceTimersByTimeAsync(0)
      })
    },
    flush: async () => {
      for (let i = 0; i < 80; i += 1) {
        await act(async () => {
          await vi.advanceTimersByTimeAsync(0)
        })
        if (s.streams?.streamsSettled && !s.streams.streamsReading && !s.loading) {
          await persistence.flush()
          return
        }
      }
      throw new Error('Timed out waiting for task streams and list to settle')
    },
    unmount: () => {
      persistence.stop()
      act(() => root?.unmount())
      root = null
    }
  }
}

describe('useTaskStreams per-query stale sync (STA-32918)', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('preserves fresh and persisted GitHub and GitLab caches on reopen after narrowing filters', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval'] })
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const store = createMemoryStore('host-1')
    try {
      const first = mountHarness({
        selectedRepoIds: [LOCAL_A.id, LOCAL_B.id],
        selectedGitLabTodoRepoId: LOCAL_A.id,
        visibleProviders: ['github', 'gitlab'],
        queryClient,
        store
      })
      try {
        await first.flush()
        first.setTab('issues')
        await first.flush()
        first.setTab('for-you')
        first.setRepos([LOCAL_B.id])
        first.setTodo(LOCAL_B.id)
        await first.flush()
        first.setTab('issues')
        await first.flush()
        first.setTab('for-you')
        await first.flush()
      } finally {
        first.unmount()
      }
      const persistedBefore = new Set(store.rows.keys())
      expect(persistedBefore.size).toBeGreaterThan(0)

      const reopened = mountHarness({
        selectedRepoIds: [LOCAL_B.id],
        selectedGitLabTodoRepoId: LOCAL_B.id,
        visibleProviders: ['github', 'gitlab'],
        queryClient,
        store
      })
      try {
        await reopened.flush()
        expect(reopened.sent).toEqual([])
        expect(new Set(store.rows.keys())).toEqual(persistedBefore)
        expect(reopened.titles()).toEqual([
          'Review PR on local-2',
          'My PR on local-2',
          'Assigned issue on local-2',
          'GitLab todo on local-2'
        ])
        reopened.setRepos([LOCAL_A.id, LOCAL_B.id])
        reopened.setTodo(LOCAL_A.id)
        await reopened.flush()
        expect(reopened.sent).toEqual([])
        expect(reopened.titles()).toContain('Assigned issue on local-1')
        expect(reopened.titles()).toContain('GitLab todo on local-1')

        reopened.setTab('issues')
        await reopened.flush()
        reopened.setRepos([LOCAL_B.id])
        await reopened.flush()
        expect(reopened.sent.filter((c) => c.method.startsWith('gitlab.'))).toEqual([])
        expect(reopened.titles()).toEqual(['GitLab issue on local-2'])
      } finally {
        reopened.unmount()
      }
    } finally {
      queryClient.clear()
    }
  })

  it('evicts only widened server streams and tasks.list entries on live and remount arrival while ignoring unselected servers', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval'] })
    const liveClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const liveStore = createMemoryStore('host-1')
    const live = mountHarness({
      selectedRepoIds: [LOCAL_B.id],
      visibleProviders: ['github'],
      queryClient: liveClient,
      store: liveStore
    })
    try {
      await live.flush()
      const localKeys = [...liveStore.rows.keys()]
      live.setRepos([SRV_1.id])
      await live.flush()
      expect(live.titles()).toContain('Assigned issue on local-1')

      live.sent.length = 0
      live.connect([SRV_2])
      await live.flush()
      expect(live.sent).toEqual([])

      live.sent.length = 0
      live.connect([SRV_2, SRV_1])
      await live.flush()
      expect(
        live.sent.filter((c) => c.method === 'github.listWorkItemsBatch').map((c) => c.params?.repo)
      ).toEqual(['id:server-1'])
      expect(localKeys.every((k) => liveStore.rows.has(k))).toBe(true)

      live.sent.length = 0
      live.setRepos([LOCAL_B.id])
      await live.flush()
      expect(live.sent).toEqual([])
    } finally {
      live.unmount()
      liveClient.clear()
    }

    // Issues-only remount (no GitHub tasks.stream): evicts widened server-1 tasks.list while keeping local-2 tasks.list.
    const issuesClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const issuesStore = createMemoryStore('host-1')
    try {
      const before = mountHarness({
        selectedRepoIds: [LOCAL_B.id],
        initialTab: 'issues',
        visibleProviders: ['github'],
        queryClient: issuesClient,
        store: issuesStore
      })
      let localListKeys: string[]
      try {
        await before.flush()
        localListKeys = [...issuesStore.rows.keys()]
        before.setRepos([SRV_1.id])
        await before.flush()
        expect(before.items().map((i) => i.title)).toContain('Assigned issue on local-1')
      } finally {
        before.unmount()
      }
      const after = mountHarness({
        selectedRepoIds: [LOCAL_B.id],
        initialTab: 'issues',
        initialServerRepos: [SRV_1],
        visibleProviders: ['github'],
        queryClient: issuesClient,
        store: issuesStore
      })
      try {
        await after.flush()
        const keyFor = (repos: string) =>
          taskListKey('host-1', {
            provider: 'github',
            kind: 'issues',
            query: 'is:issue is:open',
            repos
          })
        expect(issuesClient.getQueryData(keyFor(SRV_1.id))).toBeUndefined()
        expect(issuesClient.getQueryData(keyFor(LOCAL_B.id))).toBeDefined()
        expect(localListKeys.every((k) => issuesStore.rows.has(k))).toBe(true)
        expect(issuesStore.rows.size).toBe(localListKeys.length)
      } finally {
        after.unmount()
      }
    } finally {
      issuesClient.clear()
    }
  })

  it('evicts disconnected server rows when a widened selection loses an available server while keeping unselected server arrivals quiet (STA-32972)', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval'] })
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const store = createMemoryStore('host-1')
    const harness = mountHarness({
      selectedRepoIds: [SRV_1.id],
      initialTab: 'issues',
      initialServerRepos: [SRV_2],
      visibleProviders: ['github', 'gitlab'],
      queryClient,
      store
    })
    try {
      // SRV_1 is unavailable so Tasks widens to [LOCAL_A, LOCAL_B, SRV_2].
      await harness.flush()
      expect(harness.items().map((i) => i.title)).toContain('Assigned issue on server-2')
      expect(harness.titles()).toContain('GitLab issue on server-2')

      // Also populate For you while widened to [LOCAL_A, LOCAL_B, SRV_2].
      harness.setTab('for-you')
      await harness.flush()
      expect(harness.titles()).toContain('Assigned issue on server-2')

      // Switch back to Issues and disconnect SRV_2 while SRV_1 is still unavailable.
      harness.setTab('issues')
      await harness.flush()
      harness.sent.length = 0
      harness.connect([])
      await harness.flush()

      expect(harness.items().map((i) => i.title)).not.toContain('Assigned issue on server-2')
      expect(harness.items().map((i) => i.title)).toContain('Assigned issue on local-1')
      expect(harness.titles()).not.toContain('GitLab issue on server-2')
      expect(harness.titles()).toContain('GitLab issue on local-1')

      // Switching to For you must also reload without SRV_2's rows.
      harness.setTab('for-you')
      await harness.flush()
      expect(harness.titles()).not.toContain('Assigned issue on server-2')
      expect(harness.titles()).toContain('Assigned issue on local-1')

      // Connecting an unselected server (SRV_2) while still widened must still issue 0 RPCs (STA-32918).
      harness.sent.length = 0
      harness.connect([SRV_2])
      await harness.flush()
      expect(harness.sent).toEqual([])

      // Once SRV_1 itself loads, disconnecting SRV_1 and then unrelated SRV_2 preserves SRV_1's shown rows.
      harness.connect([SRV_1, SRV_2])
      await harness.flush()
      expect(harness.titles()).toContain('Assigned issue on server-1')
      harness.sent.length = 0
      harness.connect([SRV_2])
      await harness.flush()
      harness.connect([])
      await harness.flush()
      expect(harness.sent).toEqual([])
      expect(harness.titles()).toContain('Assigned issue on server-1')
    } finally {
      harness.unmount()
      queryClient.clear()
    }
  })

  it('keeps a server project saved list in memory and on disk when its server disconnects and returns while viewing another project (STA-32971)', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval'] })
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const store = createMemoryStore('host-1')
    const harness = mountHarness({
      selectedRepoIds: [SRV_1.id],
      initialTab: 'for-you',
      initialServerRepos: [SRV_1],
      visibleProviders: ['github', 'gitlab'],
      queryClient,
      store
    })
    try {
      // Load both For you and Issues for SRV_1.
      await harness.flush()
      expect(harness.titles()).toContain('Assigned issue on server-1')
      harness.setTab('issues')
      await harness.flush()
      expect(harness.items().map((i) => i.title)).toEqual(['Assigned issue on server-1'])
      expect(harness.titles()).toEqual(['GitLab issue on server-1'])

      const srv1ListKey = taskListKey('host-1', {
        provider: 'github',
        kind: 'issues',
        query: 'is:issue is:open',
        repos: SRV_1.id
      })
      expect(queryClient.getQueryData(srv1ListKey)).toBeDefined()
      const srv1PersistedKeys = [...store.rows.keys()]
      expect(srv1PersistedKeys.length).toBeGreaterThan(0)

      // Switch to LOCAL_A on the main computer.
      harness.setRepos([LOCAL_A.id])
      await harness.flush()
      expect(harness.items().map((i) => i.title)).toEqual(['Assigned issue on local-1'])

      // Second server (SRV_1) disconnects and reconnects within 10 minutes.
      harness.sent.length = 0
      harness.connect([])
      await harness.flush()
      harness.connect([SRV_1])
      await harness.flush()

      // SRV_1's saved list must remain intact in memory and on disk with zero RPCs while viewing LOCAL_A.
      expect(harness.sent).toEqual([])
      expect(queryClient.getQueryData(srv1ListKey)).toBeDefined()
      expect(srv1PersistedKeys.every((key) => store.rows.has(key))).toBe(true)

      // Switching back to SRV_1 on For you within 60s reuses the intact saved stream with 0 RPCs.
      harness.setTab('for-you')
      await harness.flush()
      harness.sent.length = 0
      harness.setRepos([SRV_1.id])
      await harness.flush()
      expect(harness.sent).toEqual([])
      expect(harness.titles()).toContain('Assigned issue on server-1')
    } finally {
      harness.unmount()
      queryClient.clear()
    }
  })

  it('cancels an in-flight [A, B] refresh and keeps zero B items when server B answers and disconnects before A finishes (STA-33049)', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval'] })
    const hasInFlight = (qc: QueryClient) =>
      qc
        .getQueryCache()
        .getAll()
        .some((q) => readStreamInFlightSource(qc, q.queryHash) !== undefined)

    // 1. Batched GitHub streams on For you (all projects selected).
    const forYouClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const forYou = mountHarness({
      selectedRepoIds: [],
      initialDesktopRepos: [LOCAL_A],
      visibleProviders: ['github'],
      queryClient: forYouClient,
      store: createMemoryStore('host-1')
    })
    try {
      await forYou.flush()
      forYou.sent.length = 0
      forYou.holdRepos([LOCAL_A.id])
      forYou.connect([SRV_1])
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0)
      })
      expect(
        forYou.sent
          .filter((c) => c.method === 'github.listWorkItemsBatch')
          .map((c) => c.params?.repo)
          .sort()
      ).toEqual(['id:local-1', 'id:server-1'])

      forYou.sent.length = 0
      forYou.connect([])
      await forYou.releaseHeld()
      await forYou.flush()

      expect(
        forYou.sent
          .filter((c) => c.method === 'github.listWorkItemsBatch')
          .map((c) => c.params?.repo)
      ).toEqual(['id:local-1'])
      expect(forYou.titles()).toEqual([
        'Review PR on local-1',
        'My PR on local-1',
        'Assigned issue on local-1'
      ])
      expect(hasInFlight(forYouClient)).toBe(false)
    } finally {
      forYou.unmount()
      forYouClient.clear()
    }

    // 2. Non-batched GitLab stream + active GitHub list on Issues (all projects selected).
    const issuesClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const issues = mountHarness({
      selectedRepoIds: [],
      initialDesktopRepos: [LOCAL_A],
      initialTab: 'issues',
      visibleProviders: ['github', 'gitlab'],
      queryClient: issuesClient,
      store: createMemoryStore('host-1')
    })
    try {
      await issues.flush()
      issues.sent.length = 0
      issues.holdRepos([LOCAL_A.id])
      issues.connect([SRV_1])
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0)
      })
      expect(
        issues.sent
          .filter((c) => c.method === 'gitlab.listWorkItems')
          .map((c) => c.params?.repo)
          .sort()
      ).toEqual(['id:local-1', 'id:server-1'])
      expect(
        issues.sent
          .filter((c) => c.method === 'github.listWorkItems')
          .map((c) => c.params?.repo)
          .sort()
      ).toEqual(['id:local-1', 'id:server-1'])

      issues.sent.length = 0
      issues.connect([])
      await issues.releaseHeld()
      await issues.flush()

      expect(
        issues.sent.filter((c) => c.method === 'gitlab.listWorkItems').map((c) => c.params?.repo)
      ).toEqual(['id:local-1'])
      expect(
        issues.sent.filter((c) => c.method === 'github.listWorkItems').map((c) => c.params?.repo)
      ).toEqual(['id:local-1'])
      expect(issues.items().map((i) => i.title)).toEqual(['Assigned issue on local-1'])
      expect(issues.titles()).toEqual(['GitLab issue on local-1'])
      expect(hasInFlight(issuesClient)).toBe(false)
    } finally {
      issues.unmount()
      issuesClient.clear()
    }
  })
})
