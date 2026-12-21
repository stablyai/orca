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
import type { RuntimeHydrationModel } from '../screen-state/use-mobile-tasks-runtime-hydration'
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

function mountTasksHarness(repos: RepoSummary[] = [REPO]) {
  const sent: RecordedRequest[] = []
  let distroRunning = false
  const client: RpcClient = {
    sendRequest: async (method, params): Promise<RpcResponse> => {
      const record = isRecord(params) ? params : undefined
      sent.push({ method, params: record })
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
  const jiraConnection = { connected: false, sites: [], selection: null, credentialError: null }
  const githubProjectSettings = { recent: [], lastViewByProject: {}, activeProject: null }
  let latest!: ReturnType<typeof useHarness>

  function useHarness() {
    const [items, setItems] = useState<TaskItem[]>([])
    const [error, setError] = useState('')
    const [loading, setLoading] = useState(false)
    const [refreshing, setRefreshing] = useState(false)
    const [githubPages, setGithubPages] = useState<Extract<TaskItem, { provider: 'github' }>[][]>(
      []
    )
    const [githubCountedTotalPages, setGithubCountedTotalPages] = useState<number | null>(null)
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
      gitlabFilter: 'opened' as const,
      gitlabView: 'project' as const,
      hostCapabilities: null,
      hostId: 'host-1',
      items,
      jiraAccountBindingRef,
      jiraConnection,
      jiraFilter: 'assigned' as const,
      jiraStatusRequestIdRef,
      keepSettings: noop,
      linearAccountBindingRef,
      linearApiKeyDraft: '',
      linearConnectState: 'idle' as const,
      linearConnected: false,
      linearFilter: 'all' as const,
      linearOrderBy: 'priority' as const,
      loadGenerationRef,
      loading,
      persistGitHubProjectSettings: noop,
      provider: 'github' as const,
      repoListEnsureLoaded,
      repoListReload,
      repos,
      resetGitHubItemsState: () => {
        setGithubPages([])
        setGithubCountedTotalPages(null)
      },
      selectedGitLabTodoRepoId: null,
      selectedHostedRepos: repos,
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
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests supply the slice of RuntimeHydrationModel read by the task-list loading hooks.
    const base = baseInput as unknown as RuntimeHydrationModel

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
