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
import type { TasksTab } from './task-view'
import { useMobileTasksProviderLoadActions } from './use-mobile-tasks-provider-load-actions'
import { useMobileTasksTaskListLoading } from './use-mobile-tasks-task-list-loading'
import { useTaskStreams, type TaskStreamsModel } from './use-task-streams'

vi.mock('react-native', () => ({}))

type RecordedCall = {
  method: string
  params: Record<string, unknown> | undefined
}

const NOOP = () => {}
const DISCONNECTED_JIRA = { connected: false, sites: [], selection: null, credentialError: null }
const WS_A_ISSUE = {
  id: 'ws-a:ENG-1',
  identifier: 'ENG-1',
  title: 'Workspace A task',
  url: 'https://linear.app/ws-a/issue/ENG-1',
  updatedAt: '2026-12-20T00:00:00Z',
  priority: 2,
  labels: [],
  state: { name: 'In Progress', type: 'started', color: '#f2c94c' },
  team: { id: 'team-a', name: 'team-a', key: 'ENG' },
  workspaceId: 'ws-a',
  workspaceName: 'ws-a'
}

const LOCAL_REPO_A: RepoSummary = {
  id: 'local-1',
  displayName: 'local-app',
  path: '/local/app',
  kind: 'git'
}
const LOCAL_REPO_B: RepoSummary = {
  id: 'local-2',
  displayName: 'local-docs',
  path: '/local/docs',
  kind: 'git'
}
const SERVER_REPO_1: RepoSummary = {
  id: 'server-1',
  displayName: 'remote-api',
  path: '/srv/api',
  kind: 'git',
  executionHostId: 'runtime:srv-1'
}
const SERVER_REPO_2: RepoSummary = {
  id: 'server-2',
  displayName: 'remote-other',
  path: '/srv/other',
  kind: 'git',
  executionHostId: 'runtime:srv-2'
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function createMemoryStoreBackend(hostId: string) {
  const rows = new Map<string, string>()
  const backend: OrcaQueryStoreBackend = {
    hostId,
    read: async (keys) => ({ status: 'ok', values: keys.map((key) => rows.get(key) ?? null) }),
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

function makeGitHubRepoItem(repoId: string, query: string) {
  if (query.includes('review-requested:@me')) {
    return {
      id: `${repoId}:pr:1`,
      type: 'pr' as const,
      number: 1,
      title: `Review PR on ${repoId}`,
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
      title: `My PR on ${repoId}`,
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
    title: `Assigned issue on ${repoId}`,
    state: 'open',
    url: `https://github.com/acme/${repoId}/issues/3`,
    labels: [],
    updatedAt: '2026-12-20T00:00:00Z',
    author: 'carol'
  }
}

function createLateServerHarness(options: {
  selectedRepoIds: readonly string[]
  selectedGitLabTodoRepoId?: string | null
  visibleProviders: readonly TaskProvider[]
  initialTab?: TasksTab
  initialDesktopRepos?: readonly RepoSummary[]
  initialServerRepos?: readonly RepoSummary[]
  initialHydrated?: boolean
  queryClient?: QueryClient
  withPersistence?: boolean
}) {
  const sent: RecordedCall[] = []
  let currentDesktopRepos: RepoSummary[] = [
    ...(options.initialDesktopRepos ?? [LOCAL_REPO_A, LOCAL_REPO_B])
  ]
  let currentServerRepos: RepoSummary[] = [...(options.initialServerRepos ?? [])]
  let holdGitHubRepos = new Set<string>()
  let failGitHubRepos = new Set<string>()
  let holdRepoListEnsureCount = 0
  const heldResolvers: (() => void)[] = []
  const heldRepoListResolvers: (() => void)[] = []

  const client: RpcClient = {
    sendRequest: async (method, params): Promise<RpcResponse> => {
      const record = isRecord(params) ? params : undefined
      sent.push({ method, params: record })
      const repoParam = typeof record?.repo === 'string' ? record.repo : ''
      const repoId = repoParam.replace(/^id:/, '')
      if (method === 'github.listWorkItemsBatch') {
        if (holdGitHubRepos.has(repoId)) {
          await new Promise<void>((resolve) => {
            heldResolvers.push(resolve)
          })
        }
        if (failGitHubRepos.has(repoId)) {
          return {
            id: String(sent.length),
            ok: false,
            error: { code: 'runtime_error', message: `GitHub failed for ${repoId}` }
          }
        }
        const queries = Array.isArray(record?.queries)
          ? record.queries.filter((q): q is string => typeof q === 'string')
          : []
        return {
          id: String(sent.length),
          ok: true,
          result: {
            results: queries.map((query) => ({ items: [makeGitHubRepoItem(repoId, query)] }))
          }
        }
      }
      if (method === 'github.listWorkItems') {
        const query = typeof record?.query === 'string' ? record.query : ''
        return {
          id: String(sent.length),
          ok: true,
          result: { items: [makeGitHubRepoItem(repoId, query)] }
        }
      }
      if (method === 'github.countWorkItems') {
        return { id: String(sent.length), ok: true, result: 1 }
      }
      if (method === 'gitlab.listWorkItems') {
        return {
          id: String(sent.length),
          ok: true,
          result: {
            items: [
              {
                id: `${repoId}:gl:1`,
                type: 'issue',
                number: 1,
                title: `GitLab issue on ${repoId}`,
                state: 'opened',
                url: `https://gitlab.com/acme/${repoId}/-/issues/1`,
                labels: [],
                updatedAt: '2026-12-20T00:00:00Z',
                author: 'alice'
              }
            ]
          }
        }
      }
      if (method === 'gitlab.todos') {
        return {
          id: String(sent.length),
          ok: true,
          result: [
            {
              id: 1,
              actionName: 'assigned',
              targetType: 'Issue',
              targetIid: 1,
              targetTitle: `GitLab todo on ${repoId}`,
              targetUrl: `https://gitlab.com/acme/${repoId}/-/issues/1`,
              projectPath: `acme/${repoId}`,
              updatedAt: '2026-12-20T00:00:00Z'
            }
          ]
        }
      }
      if (method === 'linear.listIssues') {
        return { id: String(sent.length), ok: true, result: { items: [WS_A_ISSUE] } }
      }
      return { id: String(sent.length), ok: true, result: null }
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

  const queryClient =
    options.queryClient ?? new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const store = options.withPersistence ? createMemoryStoreBackend('host-1') : null
  const persistence = store ? createHostQueryPersistence(queryClient, store.backend) : null
  const selectedRepoIds = new Set(options.selectedRepoIds)
  const selectedLinearTeamIds = new Set<string>()
  let inFlightDesktopReload: Promise<RepoSummary[]> | null = null
  const repoListEnsureLoaded = async () => {
    if (inFlightDesktopReload) {
      return [...(await inFlightDesktopReload), ...currentServerRepos]
    }
    if (holdRepoListEnsureCount > 0) {
      holdRepoListEnsureCount -= 1
      await new Promise<void>((resolve) => {
        heldRepoListResolvers.push(resolve)
      })
    }
    return [...currentDesktopRepos, ...currentServerRepos]
  }
  let setDesktopReposState!: (next: RepoSummary[]) => void
  let setServerReposState!: (next: RepoSummary[]) => void
  let setSelectedGitLabTodoRepoIdState!: (next: string | null) => void
  let setTabState!: (tab: TasksTab) => void
  let setHydratedState!: (hydrated: boolean) => void
  let latestStreams!: TaskStreamsModel
  let latestItems: TaskItem[] = []
  let latestRefreshing = false

  function Harness() {
    const [tasksView, setTasksView] = useState<TasksTab>(options.initialTab ?? 'for-you')
    const [desktopRepos, setDesktopRepos] = useState<RepoSummary[]>(() => [...currentDesktopRepos])
    const [serverRepoList, setServerRepoList] = useState<RepoSummary[]>(() => [
      ...(options.initialServerRepos ?? [])
    ])
    const [selectedGitLabTodoRepoId, setSelectedGitLabTodoRepoId] = useState<string | null>(
      options.selectedGitLabTodoRepoId ?? null
    )
    const [taskStateHydrated, setTaskStateHydrated] = useState(options.initialHydrated ?? true)
    const [items, setItems] = useState<TaskItem[]>([])
    const [refreshing, setRefreshing] = useState(false)
    setDesktopReposState = setDesktopRepos
    setServerReposState = setServerRepoList
    setSelectedGitLabTodoRepoIdState = setSelectedGitLabTodoRepoId
    setTabState = setTasksView
    setHydratedState = setTaskStateHydrated
    latestItems = items
    latestRefreshing = refreshing

    const repos = useMemo(
      () => (serverRepoList.length === 0 ? desktopRepos : [...desktopRepos, ...serverRepoList]),
      [desktopRepos, serverRepoList]
    )
    const effectiveRepoKey = [...reconcileRepoSelection(repos, [...selectedRepoIds])]
      .sort()
      .join('\n')
    const effectiveRepoIds = useMemo(
      (): ReadonlySet<string> => new Set(effectiveRepoKey ? effectiveRepoKey.split('\n') : []),
      [effectiveRepoKey]
    )

    const clientRef = useRef<RpcClient | null>(client)
    const loadGenerationRef = useRef(0)
    const defaultLinearTeamSelectionRef = useRef<string[] | null>(null)
    const jiraAccountBindingRef = useRef(null)
    const jiraStatusRequestIdRef = useRef(0)
    const githubKind = tasksView === 'prs' ? ('prs' as const) : ('issues' as const)
    const appliedQuery =
      tasksView === 'for-you' ? '' : `is:${githubKind === 'prs' ? 'pr' : 'issue'} is:open`

    const baseInput = {
      appliedQuery,
      client,
      clientRef,
      connState: 'connected' as const,
      defaultLinearTeamSelectionRef,
      effectiveRepoIds,
      githubKind,
      githubMode: 'items' as const,
      gitlabMissing: false,
      hiddenSources: [] as const,
      hostCapabilities: null,
      hostId: 'host-1',
      items,
      jiraAccountBindingRef,
      jiraConnection: DISCONNECTED_JIRA,
      jiraStatusRequestIdRef,
      keepSettings: NOOP,
      linearConnected: options.visibleProviders.includes('linear'),
      linearFilter: 'all' as const,
      linearOrderBy: 'updated' as const,
      loadGenerationRef,
      provider: 'github' as const,
      repoListEnsureLoaded,
      repos,
      resetGitHubItemsState: NOOP,
      selectedGitLabTodoRepoId,
      selectedLinearTeamIds,
      selectedLinearWorkspaceId: 'ws-a',
      selectedRepoIds,
      serverRepoList,
      setError: NOOP,
      setGithubCountedTotalPages: NOOP,
      setGithubPages: NOOP,
      setGithubRepoSources: NOOP,
      setGithubSourceErrors: NOOP,
      setGithubSourceFallbacks: NOOP,
      setItems,
      setJiraConnection: NOOP,
      setLinearConnected: NOOP,
      setLinearTeams: NOOP,
      setLinearWorkspaces: NOOP,
      setLoading: NOOP,
      setRefreshing,
      setSelectedLinearTeamIds: NOOP,
      setSelectedLinearWorkspaceId: NOOP,
      setTaskListSettled: NOOP,
      taskState: 'open' as const,
      taskStateHydrated,
      taskUiReady: taskStateHydrated,
      tasksSupported: true,
      tasksView,
      visibleProviders: options.visibleProviders
    }

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests wire real task-stream and list-loading stages with a minimal screen-state stub.
    const providerActions = useMobileTasksProviderLoadActions(baseInput as never)
    const taskStreams = useTaskStreams(providerActions)
    const listLoading = useMobileTasksTaskListLoading(taskStreams)
    useEffect(() => {
      void listLoading.loadTasks()
    }, [listLoading.loadTasks])
    latestStreams = taskStreams
    return null
  }

  let root: ReactTestRenderer | null = null
  const flush = async () => {
    for (let step = 0; step < 80; step += 1) {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0)
      })
      if (latestStreams.streamsSettled && !latestStreams.streamsReading) {
        return
      }
    }
    throw new Error('Timed out waiting for late-server task streams to settle')
  }

  return {
    sent,
    queryClient,
    persistence,
    storeRows: () => store?.rows,
    model: () => latestStreams,
    items: () => latestItems,
    refreshing: () => latestRefreshing,
    streamTitles: () =>
      latestStreams.streamRows.flatMap((row) => row.items.map((item) => item.title)),
    holdGitHubRepos: (repoIds: string[]) => {
      holdGitHubRepos = new Set(repoIds)
    },
    failGitHubRepos: (repoIds: string[]) => {
      failGitHubRepos = new Set(repoIds)
    },
    holdNextRepoListEnsure: (count = 1) => {
      holdRepoListEnsureCount = count
    },
    releaseHeldGitHub: async () => {
      holdGitHubRepos = new Set()
      await act(async () => {
        for (const resolve of heldResolvers.splice(0)) {
          resolve()
        }
        await vi.advanceTimersByTimeAsync(0)
      })
    },
    releaseHeldRepoList: async () => {
      await act(async () => {
        for (const resolve of heldRepoListResolvers.splice(0)) {
          resolve()
        }
        await vi.advanceTimersByTimeAsync(0)
      })
    },
    connectServerRepos: (next: RepoSummary[]) => {
      currentServerRepos = next
      act(() => {
        setServerReposState(next)
      })
    },
    refreshWithDesktopRepos: async (next: RepoSummary[]) => {
      // Mirrors refreshTasks: repoListReload() publishes the new desktop list while refreshTaskStreams() joins it.
      let resolveReload!: (repos: RepoSummary[]) => void
      inFlightDesktopReload = new Promise<RepoSummary[]>((resolve) => {
        resolveReload = resolve
      })
      let refreshPromise!: Promise<void>
      act(() => {
        refreshPromise = latestStreams.refreshTaskStreams({})
      })
      currentDesktopRepos = next
      await act(async () => {
        setDesktopReposState(next)
        resolveReload(next)
        inFlightDesktopReload = null
        await vi.advanceTimersByTimeAsync(0)
        await refreshPromise
      })
    },
    setSelectedGitLabTodoRepoId: (next: string | null) => {
      act(() => {
        setSelectedGitLabTodoRepoIdState(next)
      })
    },
    setHydrated: (hydrated: boolean) => {
      act(() => {
        setHydratedState(hydrated)
      })
    },
    setTab: (tab: TasksTab) => {
      act(() => {
        setTabState(tab)
      })
    },
    flush,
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
      persistence?.stop()
      act(() => root?.unmount())
      root = null
    }
  }
}

describe('useTaskStreams late server repo arrival (STA-32755)', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('re-reads For you for only the selected server project when that server connects late without re-reading Linear or wiping on transient disconnect', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval'] })
    const harness = createLateServerHarness({
      selectedRepoIds: [SERVER_REPO_1.id],
      visibleProviders: ['github', 'linear']
    })
    try {
      harness.mount()
      await harness.flush()
      expect(harness.sent.filter((call) => call.method === 'linear.listIssues')).toHaveLength(1)

      harness.sent.length = 0
      harness.connectServerRepos([SERVER_REPO_1])
      await harness.flush()

      expect(
        harness.sent
          .filter((call) => call.method === 'github.listWorkItemsBatch')
          .map((call) => call.params?.repo)
      ).toEqual(['id:server-1'])
      expect(harness.sent.filter((call) => call.method === 'linear.listIssues')).toHaveLength(0)
      expect(harness.refreshing()).toBe(false)
      expect(harness.streamTitles()).toEqual([
        'Review PR on server-1',
        'My PR on server-1',
        'Assigned issue on server-1',
        'Workspace A task'
      ])

      // Transient server disconnect must not wipe server-1 rows even across tab switches within 60s.
      harness.sent.length = 0
      harness.connectServerRepos([])
      await harness.flush()
      harness.setTab('issues')
      await harness.flush()
      harness.sent.length = 0
      harness.setTab('for-you')
      await harness.flush()

      expect(harness.sent.filter((call) => call.method.startsWith('github.'))).toEqual([])
      expect(harness.streamTitles()).toEqual([
        'Review PR on server-1',
        'My PR on server-1',
        'Assigned issue on server-1',
        'Workspace A task'
      ])
    } finally {
      harness.unmount()
      harness.queryClient.clear()
    }
  })

  it('discards an in-flight pre-arrival local batch and non-batched GitLab read when the selected server connects', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval'] })
    const harness = createLateServerHarness({
      selectedRepoIds: [SERVER_REPO_1.id],
      visibleProviders: ['github']
    })
    try {
      harness.holdGitHubRepos([LOCAL_REPO_A.id, LOCAL_REPO_B.id])
      harness.mount()
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0)
      })
      harness.connectServerRepos([SERVER_REPO_1])
      await harness.flush()

      await harness.releaseHeldGitHub()
      await harness.flush()
      expect(harness.streamTitles()).toEqual([
        'Review PR on server-1',
        'My PR on server-1',
        'Assigned issue on server-1'
      ])
    } finally {
      harness.unmount()
      harness.queryClient.clear()
    }

    // Non-batched readStream (GitLab project on Issues) held on repoListEnsureLoaded must not cancel server-1 read.
    const gitlabHarness = createLateServerHarness({
      selectedRepoIds: [SERVER_REPO_1.id],
      visibleProviders: ['gitlab'],
      initialTab: 'issues'
    })
    try {
      gitlabHarness.holdNextRepoListEnsure(1)
      gitlabHarness.mount()
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0)
      })
      gitlabHarness.connectServerRepos([SERVER_REPO_1])
      await gitlabHarness.flush()
      await gitlabHarness.releaseHeldRepoList()
      await gitlabHarness.flush()

      expect(gitlabHarness.model().streamNotice).toBe('')
      expect(gitlabHarness.streamTitles()).toEqual(['GitLab issue on server-1'])
    } finally {
      gitlabHarness.unmount()
      gitlabHarness.queryClient.clear()
    }
  })

  it('evicts persisted local rows across tabs, clears cross-tab failures, and keeps gitlab.todos scoped independently', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval'] })
    const harness = createLateServerHarness({
      selectedRepoIds: [SERVER_REPO_1.id],
      visibleProviders: ['github', 'gitlab'],
      withPersistence: true
    })
    try {
      // Pre-arrival GitHub read fails on For you while widened local rows would otherwise persist.
      harness.failGitHubRepos([LOCAL_REPO_A.id, LOCAL_REPO_B.id])
      harness.mount()
      await harness.flush()
      expect(harness.model().streamNotice).toContain('GitHub failed')

      // Switch to Issues, let GitLab local rows persist to disk, then let server-1 connect.
      harness.failGitHubRepos([])
      harness.setTab('issues')
      await harness.flush()
      await harness.persistence?.flush()
      expect(harness.streamTitles()).toEqual(['GitLab issue on local-1', 'GitLab issue on local-2'])

      harness.sent.length = 0
      harness.connectServerRepos([SERVER_REPO_1])
      await harness.flush()

      expect(harness.streamTitles()).toEqual(['GitLab issue on server-1'])
      expect(harness.items().map((item) => item.title)).toEqual(['Assigned issue on server-1'])

      // Returning to For you within 60s clears the stale local failure, re-reads GitHub for server-1,
      // and does not needlessly re-read gitlab.todos (which stayed on local-1).
      harness.sent.length = 0
      harness.setTab('for-you')
      await harness.flush()

      expect(harness.model().streamNotice).toBe('')
      expect(
        harness.sent
          .filter((call) => call.method === 'github.listWorkItemsBatch')
          .map((call) => call.params?.repo)
      ).toEqual(['id:server-1'])
      expect(harness.sent.filter((call) => call.method === 'gitlab.todos')).toHaveLength(0)
      expect(harness.streamTitles()).toEqual([
        'Review PR on server-1',
        'My PR on server-1',
        'Assigned issue on server-1',
        'GitLab todo on local-1'
      ])
    } finally {
      harness.unmount()
      harness.queryClient.clear()
    }

    // Explicit GitLab todo inbox on server-1 warns while missing, re-reads only gitlab.todos on arrival,
    // warns again on disconnect, and recovers on reconnect without touching GitHub or GitLab project.
    const todoHarness = createLateServerHarness({
      selectedRepoIds: [LOCAL_REPO_A.id],
      selectedGitLabTodoRepoId: SERVER_REPO_1.id,
      visibleProviders: ['github', 'gitlab']
    })
    try {
      todoHarness.mount()
      await todoHarness.flush()
      expect(todoHarness.model().streamNotice).toBe('Selected inbox source is unavailable.')
      expect(todoHarness.sent.filter((call) => call.method === 'gitlab.todos')).toHaveLength(0)

      todoHarness.sent.length = 0
      todoHarness.connectServerRepos([SERVER_REPO_1])
      await todoHarness.flush()

      expect(todoHarness.model().streamNotice).toBe('')
      expect(todoHarness.sent.map((call) => call.method)).toEqual(['gitlab.todos'])
      expect(todoHarness.streamTitles()).toContain('GitLab todo on server-1')

      todoHarness.sent.length = 0
      todoHarness.connectServerRepos([])
      await todoHarness.flush()

      expect(todoHarness.model().streamNotice).toBe('Selected inbox source is unavailable.')
      expect(todoHarness.streamTitles()).not.toContain('GitLab todo on server-1')
      expect(todoHarness.sent.filter((call) => call.method === 'gitlab.todos')).toHaveLength(0)

      todoHarness.sent.length = 0
      todoHarness.connectServerRepos([SERVER_REPO_1])
      await todoHarness.flush()

      expect(todoHarness.model().streamNotice).toBe('')
      expect(todoHarness.sent.map((call) => call.method)).toEqual(['gitlab.todos'])
      expect(todoHarness.streamTitles()).toContain('GitLab todo on server-1')
    } finally {
      todoHarness.unmount()
      todoHarness.queryClient.clear()
    }
  })

  it('evicts cached and persisted GitLab todos with a warning when the chosen inbox disappears on Refresh, without duplicate RPCs on return (STA-32759)', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval'] })
    const harness = createLateServerHarness({
      selectedRepoIds: [],
      selectedGitLabTodoRepoId: LOCAL_REPO_B.id,
      visibleProviders: ['gitlab'],
      withPersistence: true
    })
    try {
      harness.mount()
      await harness.flush()
      await harness.persistence?.flush()
      expect(harness.model().streamNotice).toBe('')
      expect(harness.streamTitles()).toEqual(['GitLab todo on local-2'])
      expect(harness.storeRows()?.size).toBe(1)

      // Desktop Refresh drops local-2: stale cached and persisted todos are evicted and the warning surfaces with 0 RPCs.
      harness.sent.length = 0
      await harness.refreshWithDesktopRepos([LOCAL_REPO_A])
      await harness.flush()
      await harness.persistence?.flush()

      expect(harness.model().streamNotice).toBe('Selected inbox source is unavailable.')
      expect(harness.streamTitles()).toEqual([])
      expect(harness.storeRows()?.size).toBe(0)
      expect(harness.sent).toEqual([])

      // Desktop Refresh brings local-2 back: sends gitlab.todos once (no duplicate RPC) and clears the warning.
      harness.sent.length = 0
      await harness.refreshWithDesktopRepos([LOCAL_REPO_A, LOCAL_REPO_B])
      await harness.flush()

      expect(harness.model().streamNotice).toBe('')
      expect(harness.sent.map((call) => call.method)).toEqual(['gitlab.todos'])
      expect(harness.streamTitles()).toEqual(['GitLab todo on local-2'])

      // Dropping local-2 again and switching back to Default checkout recovers cleanly on the remaining project.
      await harness.refreshWithDesktopRepos([LOCAL_REPO_A])
      await harness.flush()
      expect(harness.model().streamNotice).toBe('Selected inbox source is unavailable.')

      harness.sent.length = 0
      harness.setSelectedGitLabTodoRepoId(null)
      await harness.flush()

      expect(harness.model().streamNotice).toBe('')
      expect(harness.sent.map((call) => call.method)).toEqual(['gitlab.todos'])
      expect(harness.streamTitles()).toEqual(['GitLab todo on local-1'])
    } finally {
      harness.unmount()
      harness.queryClient.clear()
    }

    // Default checkout (null) with zero hosted repos stays quiet.
    const emptyDefault = createLateServerHarness({
      selectedRepoIds: [],
      initialDesktopRepos: [],
      selectedGitLabTodoRepoId: null,
      visibleProviders: ['gitlab']
    })
    try {
      emptyDefault.mount()
      await emptyDefault.flush()
      expect(emptyDefault.model().streamNotice).toBe('')
      expect(emptyDefault.streamTitles()).toEqual([])
      expect(emptyDefault.sent).toEqual([])
    } finally {
      emptyDefault.unmount()
      emptyDefault.queryClient.clear()
    }
  })

  it('re-reads server-1 on remount within 60s when server-1 arrives before hydration completes, and issues zero RPCs for unrelated servers', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval'] })
    const sharedQueryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const first = createLateServerHarness({
      selectedRepoIds: [SERVER_REPO_1.id],
      visibleProviders: ['github'],
      queryClient: sharedQueryClient,
      withPersistence: true
    })
    try {
      first.mount()
      await first.flush()
      await first.persistence?.flush()
      expect(first.streamTitles()).toContain('Assigned issue on local-1')
      first.unmount()

      // Remount within 60s: server-1 arrives BEFORE taskStateHydrated turns true.
      const second = createLateServerHarness({
        selectedRepoIds: [SERVER_REPO_1.id],
        visibleProviders: ['github'],
        initialServerRepos: [SERVER_REPO_1],
        initialHydrated: false,
        queryClient: sharedQueryClient
      })
      try {
        second.mount()
        second.setHydrated(true)
        await second.flush()

        expect(
          second.sent
            .filter((call) => call.method === 'github.listWorkItemsBatch')
            .map((call) => call.params?.repo)
        ).toEqual(['id:server-1'])
        expect(second.streamTitles()).toEqual([
          'Review PR on server-1',
          'My PR on server-1',
          'Assigned issue on server-1'
        ])
      } finally {
        second.unmount()
      }

      // Remount again within 60s BEFORE server-1 reconnects: must preserve valid server-1 rows (0 RPCs).
      const third = createLateServerHarness({
        selectedRepoIds: [SERVER_REPO_1.id],
        visibleProviders: ['github'],
        initialServerRepos: [],
        initialHydrated: false,
        queryClient: sharedQueryClient
      })
      try {
        third.mount()
        third.setHydrated(true)
        await third.flush()

        expect(third.sent).toEqual([])
        expect(third.streamTitles()).toEqual([
          'Review PR on server-1',
          'My PR on server-1',
          'Assigned issue on server-1'
        ])
      } finally {
        third.unmount()
      }
    } finally {
      sharedQueryClient.clear()
    }

    // Unrelated server arrival with a local project selected issues 0 RPCs.
    const localOnly = createLateServerHarness({
      selectedRepoIds: [LOCAL_REPO_A.id],
      visibleProviders: ['github', 'linear']
    })
    try {
      localOnly.mount()
      await localOnly.flush()
      localOnly.sent.length = 0
      localOnly.connectServerRepos([SERVER_REPO_2])
      await localOnly.flush()
      expect(localOnly.sent).toEqual([])
    } finally {
      localOnly.unmount()
      localOnly.queryClient.clear()
    }
  })
})
