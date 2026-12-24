// Only a user's Tasks Refresh or Retry may start the host's stopped WSL distro (E9); passive loads never do.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { useRef, useState } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { RpcResponse } from '../../transport/rpc/rpc-wire-types'
import type { RepoSummary } from '../mobile-tasks-provider-detail-types'
import type { TaskItem } from '../mobile-tasks-project-workspace-types'
import { useMobileTasksProjectLoadingActions } from '../project-board/use-mobile-tasks-project-loading-actions'
import type { TaskStreamsModel } from './use-task-streams'
import { useMobileTasksProviderLoadActions } from './use-mobile-tasks-provider-load-actions'
import { useMobileTasksTaskListLoading } from './use-mobile-tasks-task-list-loading'
import { useMobileTasksTaskPaginationActions } from './use-mobile-tasks-task-pagination-actions'

vi.mock('react-native', () => ({}))
vi.mock('../../platform/haptics/haptics', () => ({ triggerError: () => {} }))

const STOPPED_WSL_ERROR =
  "WSL distro 'Ubuntu' is not running. Retry, or open a terminal in it, to start it."

const REPO: RepoSummary = {
  id: 'repo-1',
  displayName: 'app',
  path: 'C:\\src\\app',
  kind: 'git'
}

const OTHER_REPO: RepoSummary = {
  id: 'repo-2',
  displayName: 'other',
  path: 'C:\\src\\other',
  kind: 'git'
}

const WORK_ITEM = {
  id: 'issue:42',
  type: 'issue' as const,
  number: 42,
  title: 'Wake WSL on retry',
  state: 'open',
  url: 'https://github.com/acme/app/issues/42',
  labels: [],
  updatedAt: '2026-12-20T00:00:00Z',
  author: 'alice'
}

type RecordedRequest = {
  method: string
  params: Record<string, unknown> | undefined
}

let root: ReactTestRenderer | null = null
let queryClient: QueryClient | null = null

afterEach(() => {
  act(() => root?.unmount())
  root = null
  queryClient?.clear()
  queryClient = null
})

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function mountTasksHarness(
  repos: RepoSummary[] = [REPO],
  respond?: (request: RecordedRequest) => RpcResponse | undefined
) {
  const sent: RecordedRequest[] = []
  let distroRunning = false
  const client: RpcClient = {
    sendRequest: async (method, params): Promise<RpcResponse> => {
      const record = isRecord(params) ? params : undefined
      const request = { method, params: record }
      sent.push(request)
      const response = respond?.(request)
      if (response) {
        return response
      }
      if (method === 'github.listWorkItems') {
        if (!distroRunning && record?.wakeWslDistro !== true) {
          return {
            id: String(sent.length),
            ok: false,
            error: { code: 'runtime_error', message: STOPPED_WSL_ERROR }
          }
        }
        if (record?.wakeWslDistro === true && repos.length === 1) {
          distroRunning = true
        }
        return {
          id: String(sent.length),
          ok: true,
          result: { items: [WORK_ITEM] }
        }
      }
      if (method === 'github.countWorkItems') {
        if (!distroRunning && record?.wakeWslDistro !== true) {
          return {
            id: String(sent.length),
            ok: false,
            error: { code: 'runtime_error', message: STOPPED_WSL_ERROR }
          }
        }
        return { id: String(sent.length), ok: true, result: 1 }
      }
      return { id: String(sent.length), ok: true, result: null }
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

  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const noop = () => {}
  const selectedRepoIds = new Set(repos.map((repo) => repo.id))
  const selectedLinearTeamIds = new Set<string>()
  const repoListEnsureLoaded = async () => repos
  const repoListReload = async () => repos
  const refreshTaskStreams = async () => {}
  const jiraConnection = { connected: false, sites: [], selection: null, credentialError: null }
  const githubProjectSettings = { recent: [], lastViewByProject: {}, activeProject: null }
  let latest!: ReturnType<typeof useHarness>
  let setSelectedHostedRepos!: (repos: RepoSummary[]) => void

  function useHarness() {
    const [items, setItems] = useState<TaskItem[]>([])
    const [error, setError] = useState('')
    const [loading, setLoading] = useState(false)
    const [refreshing, setRefreshing] = useState(false)
    const [githubPages, setGithubPages] = useState<Extract<TaskItem, { provider: 'github' }>[][]>(
      []
    )
    const [githubCountedTotalPages, setGithubCountedTotalPages] = useState<number | null>(null)
    const [selectedHostedRepos, selectHostedRepos] = useState(repos)
    setSelectedHostedRepos = selectHostedRepos
    const [githubPaginationLoading, setGithubPaginationLoading] = useState(false)
    const clientRef = useRef<RpcClient | null>(client)
    const loadGenerationRef = useRef(0)
    const defaultLinearTeamSelectionRef = useRef<string[] | null>(null)
    const jiraAccountBindingRef = useRef(null)
    const jiraStatusRequestIdRef = useRef(0)
    const linearAccountBindingRef = useRef(null)

    const baseInput = {
      appliedQuery: '',
      client,
      clientRef,
      connState: 'connected' as const,
      defaultLinearTeamSelectionRef,
      effectiveRepoIds: selectedRepoIds,
      githubKind: 'all' as const,
      githubMode: 'items' as const,
      githubPages,
      githubPaginationLoading,
      githubCountedTotalPages,
      githubProjectPasteInput: '',
      githubProjectSettings,
      hostCapabilities: null,
      hostId: 'host-1',
      items,
      jiraAccountBindingRef,
      jiraConnection,
      jiraStatusRequestIdRef,
      keepSettings: noop,
      linearAccountBindingRef,
      linearApiKeyDraft: '',
      linearConnectState: 'idle' as const,
      linearConnected: false,
      linearFilter: 'all' as const,
      linearOrderBy: 'priority' as const,
      listsGitHub: true,
      loadGenerationRef,
      loading,
      persistGitHubProjectSettings: noop,
      provider: 'github' as const,
      refreshTaskStreams,
      repoListEnsureLoaded,
      repoListReload,
      repos,
      searchText: '',
      resetGitHubItemsState: () => {
        setGithubPages([])
        setGithubCountedTotalPages(null)
      },
      selectedHostedRepos,
      selectedLinearTeamIds,
      selectedLinearWorkspaceId: null,
      selectedRepoIds,
      serverRepoList: repos,
      setAppliedGithubProjectSearch: noop,
      setError,
      setGithubCountedTotalPages,
      setGithubPages,
      setGithubPaginationLoading,
      setGithubProjectError: noop,
      setGithubProjectLoading: noop,
      setGithubProjectPartialFailures: noop,
      setGithubProjectPasteBusy: noop,
      setGithubProjectPasteError: noop,
      setGithubProjectPasteInput: noop,
      setGithubProjectSearch: noop,
      setGithubProjectTable: noop,
      setGithubProjectViews: noop,
      setGithubProjects: noop,
      setGithubRepoSources: noop,
      setGithubSourceErrors: noop,
      setGithubSourceFallbacks: noop,
      setItems,
      setJiraConnection: noop,
      setLinearApiKeyDraft: noop,
      setLinearConnectError: noop,
      setLinearConnectState: noop,
      setLinearConnected: noop,
      setLinearTeams: noop,
      setLinearWorkspaces: noop,
      setLoading,
      setPendingGitHubProjectViewSelection: noop,
      setProvider: noop,
      setRefreshing,
      setRetryingGithubSourceRepoPaths: noop,
      setSelectedLinearTeamIds: noop,
      setSelectedLinearWorkspaceId: noop,
      setShowGitHubProjectPicker: noop,
      setShowGitHubProjectViewPicker: noop,
      setShowLinearConnect: noop,
      setTaskListSettled: noop,
      setVisibleProviders: noop,
      taskStateHydrated: true,
      taskUiReady: true,
      tasksSupported: true,
      activeGitHubProject: null,
      activeGitHubProjectHost: 'github.com',
      activeGitHubProjectViewId: null
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests supply the slice of TaskStreamsModel read by the task-list loading hooks.
    const base = baseInput as unknown as TaskStreamsModel

    const providerActions = useMobileTasksProviderLoadActions(base)
    const listLoading = useMobileTasksTaskListLoading(providerActions)
    const pagination = useMobileTasksTaskPaginationActions(listLoading)
    const projectLoading = useMobileTasksProjectLoadingActions(pagination)
    return {
      ...projectLoading,
      items,
      error,
      refreshing,
      githubCountedTotalPages
    }
  }

  function Harness() {
    latest = useHarness()
    return null
  }

  act(() => {
    root = create(
      <QueryClientProvider client={queryClient!}>
        <Harness />
      </QueryClientProvider>
    )
  })

  return {
    model: () => latest,
    setSelectedHostedRepos: (next: RepoSummary[]) => act(() => setSelectedHostedRepos(next)),
    sent,
    stopDistro: () => {
      distroRunning = false
    },
    isDistroRunning: () => distroRunning
  }
}

async function flush() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
}

it('keeps passive reads passive and wakes a stopped WSL distro on Retry and Refresh', async () => {
  const harness = mountTasksHarness()

  // Passive initial load must not send wakeWslDistro and fails against the stopped WSL gate.
  await act(async () => {
    await harness.model().loadTasks()
  })
  await flush()

  expect(harness.sent).toHaveLength(1)
  expect(harness.sent[0]).toMatchObject({ method: 'github.listWorkItems' })
  expect(harness.sent[0].params).not.toHaveProperty('wakeWslDistro')
  expect(harness.isDistroRunning()).toBe(false)
  expect(harness.model().items).toEqual([])
  const passiveError = harness.model().error

  // Explicit Retry / Refresh wakes the stopped WSL distro for both list and count reads.
  harness.sent.length = 0
  await act(async () => {
    harness.model().refreshTasks()
  })
  await flush()

  const listReq = harness.sent.find((req) => req.method === 'github.listWorkItems')
  const countReq = harness.sent.find((req) => req.method === 'github.countWorkItems')
  expect(listReq?.params).toMatchObject({ wakeWslDistro: true })
  expect(countReq?.params).toMatchObject({ wakeWslDistro: true })
  expect(harness.isDistroRunning()).toBe(true)
  expect(passiveError).toBe(STOPPED_WSL_ERROR)
  expect(harness.model().error).toBe('')
  expect(harness.model().items).toHaveLength(1)
  expect(harness.model().githubCountedTotalPages).toBe(1)

  // Subsequent passive load (even while running) still omits wakeWslDistro on both list and count reads.
  harness.sent.length = 0
  await act(async () => {
    await harness.model().loadTasks()
  })
  await flush()

  const passiveList = harness.sent.find((req) => req.method === 'github.listWorkItems')
  const passiveCount = harness.sent.find((req) => req.method === 'github.countWorkItems')
  expect(passiveList?.params).not.toHaveProperty('wakeWslDistro')
  expect(passiveCount?.params).not.toHaveProperty('wakeWslDistro')

  // Explicit issue-source Retry also sends wakeWslDistro on both list and count reads.
  harness.stopDistro()
  harness.sent.length = 0
  await act(async () => {
    await harness.model().retryGitHubIssueSourceFetch(REPO.path)
  })
  await flush()

  const sourceRetryList = harness.sent.find((req) => req.method === 'github.listWorkItems')
  const sourceRetryCount = harness.sent.find((req) => req.method === 'github.countWorkItems')
  expect(sourceRetryList?.params).toMatchObject({ wakeWslDistro: true })
  expect(sourceRetryCount?.params).toMatchObject({ wakeWslDistro: true })

  // Post-mutation background refresh stays passive so it cannot boot a stopped distro.
  harness.stopDistro()
  harness.sent.length = 0
  const backgroundRefresh = harness.model().captureTaskListRefresh()
  await act(async () => {
    backgroundRefresh()
  })
  await flush()

  expect(harness.sent).toHaveLength(1)
  expect(harness.sent[0].params).not.toHaveProperty('wakeWslDistro')
  expect(harness.isDistroRunning()).toBe(false)
})

function githubPageReply(repo: string, page: number): RpcResponse {
  return {
    id: 'list',
    ok: true,
    result: {
      items: [{ ...WORK_ITEM, id: `issue:${page}`, number: page, title: `${repo} ${page}` }]
    }
  }
}

const FAILED_READ: RpcResponse = {
  id: 'list',
  ok: false,
  error: { code: 'runtime_error', message: 'Unavailable' }
}

function sourceErrorReply(source: 'issues' | 'prs', type: string, message: string): RpcResponse {
  const slug = { owner: 'acme', repo: 'other' }
  return {
    id: 'list',
    ok: true,
    result: {
      items: [],
      sources: { issues: slug, prs: slug },
      errors: { [source]: { type, message } }
    }
  }
}

function mountPagedTasks(fail: (page: number, repo: string) => RpcResponse | undefined) {
  const harness = mountTasksHarness([REPO, OTHER_REPO], ({ method, params }) => {
    if (method === 'github.countWorkItems') {
      return { id: 'count', ok: true, result: 144 }
    }
    if (method !== 'github.listWorkItems') {
      return undefined
    }
    const page = Number(params?.page)
    const repo = params?.repo === `id:${REPO.id}` ? 'app' : 'other'
    return fail(page, repo) ?? githubPageReply(repo, page)
  })
  return {
    ...harness,
    titles: () =>
      harness
        .model()
        .items.map((item) => item.title)
        .sort(),
    listReads: () =>
      harness.sent
        .filter((req) => req.method === 'github.listWorkItems')
        .map(({ params }) => [
          params?.repo,
          params?.page,
          params?.limit,
          params?.wakeWslDistro === true
        ]),
    load: () => act(() => harness.model().loadTasks()),
    scroll: () =>
      act(() => harness.model().handleGitHubPageChange(harness.model().githubPages.length)),
    retry: () => act(() => harness.model().retryGitHubPage())
  }
}

it.each<[string, string[], RpcResponse]>([
  ['one repository read fails', ['other'], FAILED_READ],
  ['every repository read fails', ['app', 'other'], FAILED_READ],
  [
    'one repository cannot read issues',
    ['other'],
    sourceErrorReply('issues', 'rate_limited', 'Rate limited')
  ],
  [
    'one repository cannot read pull requests',
    ['other'],
    sourceErrorReply('prs', 'permission_denied', 'HTTP 403')
  ]
])('holds the GitHub page when %s until Retry fills it', async (_name, failingRepos, failure) => {
  let failing = true
  const tasks = mountPagedTasks((page, repo) =>
    failing && page === 2 && failingRepos.includes(repo) ? failure : undefined
  )
  const reads = (page: number, wakes = false) => [
    [`id:${REPO.id}`, page, 36, wakes],
    [`id:${OTHER_REPO.id}`, page, 36, wakes]
  ]

  await tasks.load()
  await tasks.scroll()
  await tasks.scroll()
  expect(tasks.model().githubCanShowPagination).toBe(false)
  expect(tasks.model().error).not.toBe('')
  expect(tasks.listReads()).toEqual([...reads(1), ...reads(2)])

  await tasks.retry()
  expect(tasks.model().githubCanRetryPage).toBe(true)
  expect(tasks.titles()).not.toContain('other 2')

  // A changed repo list must not change the retried request's repos or page size.
  failing = false
  tasks.setSelectedHostedRepos([REPO, OTHER_REPO, { ...REPO, id: 'repo-3' }])
  await tasks.retry()
  expect(tasks.model().githubCanRetryPage).toBe(false)
  expect(tasks.model().error).toBe('')

  tasks.setSelectedHostedRepos([REPO, OTHER_REPO])
  await tasks.scroll()
  expect(tasks.listReads()).toEqual([
    ...reads(1),
    ...reads(2),
    ...reads(2, true),
    ...reads(2, true),
    ...reads(3)
  ])
  expect(tasks.titles()).toEqual(['app 1', 'app 2', 'app 3', 'other 1', 'other 2', 'other 3'])
})

it.each<[string, number, RpcResponse]>([
  ['its reads fail from page one', 1, FAILED_READ],
  [
    'its issues are unavailable from page one',
    1,
    sourceErrorReply('issues', 'permission_denied', 'HTTP 403')
  ],
  [
    'its pull requests are unavailable from page one',
    1,
    sourceErrorReply('prs', 'permission_denied', 'HTTP 403')
  ],
  [
    'its search reached the result window',
    2,
    sourceErrorReply(
      'issues',
      'validation_error',
      'Only the first 1000 search results are available'
    )
  ]
])('keeps paging past a repository when %s', async (_name, firstPage, failure) => {
  const tasks = mountPagedTasks((page, repo) =>
    repo === 'other' && page >= firstPage ? failure : undefined
  )

  await tasks.load()
  await tasks.scroll()
  await tasks.scroll()
  expect(tasks.model().githubCanRetryPage).toBe(false)
  expect(tasks.titles()).toEqual(expect.arrayContaining(['app 1', 'app 2', 'app 3']))
})

it('scopes issue-source banner Retry wake permission to the retried repository only', async () => {
  const harness = mountTasksHarness([REPO, OTHER_REPO])

  await act(async () => {
    await harness.model().retryGitHubIssueSourceFetch(REPO.path)
  })
  await flush()

  const listForRetried = harness.sent.find(
    (req) => req.method === 'github.listWorkItems' && req.params?.repo === `id:${REPO.id}`
  )
  const listForOther = harness.sent.find(
    (req) => req.method === 'github.listWorkItems' && req.params?.repo === `id:${OTHER_REPO.id}`
  )
  const countForRetried = harness.sent.find(
    (req) => req.method === 'github.countWorkItems' && req.params?.repo === `id:${REPO.id}`
  )
  const countForOther = harness.sent.find(
    (req) => req.method === 'github.countWorkItems' && req.params?.repo === `id:${OTHER_REPO.id}`
  )

  expect(listForRetried?.params).toMatchObject({ wakeWslDistro: true })
  expect(listForOther?.params).not.toHaveProperty('wakeWslDistro')
  expect(countForRetried?.params).toMatchObject({ wakeWslDistro: true })
  expect(countForOther?.params).not.toHaveProperty('wakeWslDistro')
})

it('keeps its place after a task closes, and the next page skips none', async () => {
  // Four full pages once two close, so only an empty fifth says the list has ended.
  const total = 4 * 36 + 2
  let open = Array.from({ length: total }, (_, index) => total - index)
  let failingPage: number | null = null
  const harness = mountTasksHarness([REPO], ({ method, params }) => {
    if (method !== 'github.listWorkItems') {
      return undefined
    }
    if (params?.page === failingPage) {
      return FAILED_READ
    }
    const limit = Number(params?.limit)
    const start = (Number(params?.page) - 1) * limit
    const items = open
      .slice(start, start + limit)
      .map((number) => ({ ...WORK_ITEM, id: `issue:${number}`, number }))
    return { id: 'list', ok: true, result: { items } }
  })
  const model = harness.model
  const numbers = () =>
    model()
      .items.flatMap((item) => (item.provider === 'github' ? [item.source.number] : []))
      .sort((a, b) => b - a)
  const scroll = () => act(() => model().handleGitHubPageChange(model().githubPages.length))
  const close = async (number: number) => {
    const closed = model().items.find(
      (item) => item.provider === 'github' && item.source.number === number
    )
    const refresh = model().captureTaskListRefresh()
    open = open.filter((candidate) => candidate !== number)
    await act(async () => refresh(closed))
    await flush()
  }

  await act(() => model().loadTasks())
  await scroll()
  const loaded = numbers().length

  // One from the first page, then one the first page's re-read says nothing about.
  await close(total)
  await close(numbers().at(-5)!)
  expect(numbers()).toEqual(open.slice(0, loaded - 2))

  // The page that holds the row which moved up fails: no later page may load past it.
  failingPage = 2
  await scroll()
  expect(model().githubCanRetryPage).toBe(true)
  expect(numbers()).toEqual(open.slice(0, loaded - 2))
  failingPage = null
  await act(() => model().retryGitHubPage())
  expect(numbers().length).toBeGreaterThan(loaded)
  expect(numbers()).toEqual(open.slice(0, numbers().length))

  while (model().githubHasMorePages) {
    await scroll()
  }
  expect(numbers()).toEqual(open)
  await close(open[0]!)
  expect(model().githubHasMorePages).toBe(false)
  expect(numbers()).toEqual(open)
})
