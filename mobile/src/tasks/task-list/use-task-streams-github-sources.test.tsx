import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { translate } from '../../i18n/mobile-i18n'
import type * as HostQueryPersistence from '../../query/host-query-persistence'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { RpcResponse } from '../../transport/rpc/rpc-wire-types'
import {
  gitHubOriginSource,
  hasGitHubIssueSourceChoice,
  issueSourceSlug
} from '../item-detail/mobile-tasks-reviewer-linear'
import type { TaskItem } from '../mobile-tasks-project-workspace-types'
import type { GitHubRepoSources, RepoSummary } from '../mobile-tasks-provider-detail-types'
import { useMobileTasksPickerProjection } from '../project-board/use-mobile-tasks-picker-projection'
import { reconcileRepoSelection } from '../repositories/hosted-repo-selection'
import type { TaskListSnapshot } from '../screen-state/task-queries'
import { taskStreamKey, taskStreamStorage } from '../screen-state/task-query-storage'
import { useMobileTasksProviderLoadActions } from './use-mobile-tasks-provider-load-actions'
import { useMobileTasksTaskListLoading } from './use-mobile-tasks-task-list-loading'
import { useTaskStreams } from './use-task-streams'
import { taskStreams } from './task-streams'
import type { TasksTab } from './task-view'

vi.mock('react-native', () => ({
  StyleSheet: { create: <T,>(styles: T) => styles },
  View: 'View',
  useColorScheme: () => 'dark'
}))

let restoreHook: ((queryClient: QueryClient, keys: readonly unknown[]) => Promise<void>) | null =
  null

vi.mock('../../query/host-query-persistence', async (importOriginal) => {
  const original = await importOriginal<typeof HostQueryPersistence>()
  return {
    ...original,
    restoreStoredHostQueries: async (queryClient: QueryClient, keys: readonly unknown[]) => {
      await restoreHook?.(queryClient, keys)
    }
  }
})

type RecordedCall = {
  method: string
  params: Record<string, unknown> | undefined
}

const NOOP = () => {}
const DISCONNECTED_JIRA = { connected: false, sites: [], selection: null, credentialError: null }

const FORK_REPO: RepoSummary = {
  id: 'repo-1',
  displayName: 'orca-fork',
  path: '/work/orca-fork',
  kind: 'git'
}

// Mirrors desktop listWorkItems/listWorkItemQueries for default ('auto'/'upstream') fork preference.
const DEFAULT_FORK_SOURCES: GitHubRepoSources = {
  issues: { owner: 'upstream-org', repo: 'orca' },
  prs: { owner: 'upstream-org', repo: 'orca' },
  originCandidate: { owner: 'alice', repo: 'orca' },
  upstreamCandidate: { owner: 'upstream-org', repo: 'orca' }
}

// Mirrors desktop response after switching issueSourcePreference to 'origin'.
const ORIGIN_FORK_SOURCES: GitHubRepoSources = {
  issues: { owner: 'alice', repo: 'orca' },
  prs: { owner: 'alice', repo: 'orca' },
  originCandidate: { owner: 'alice', repo: 'orca' },
  upstreamCandidate: { owner: 'upstream-org', repo: 'orca' }
}

const PLAIN_SOURCES: GitHubRepoSources = {
  issues: { owner: 'bob', repo: 'plain' },
  prs: { owner: 'bob', repo: 'plain' },
  originCandidate: { owner: 'bob', repo: 'plain' },
  upstreamCandidate: null
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function makeClient(options: {
  sent: RecordedCall[]
  getSourcesByRepoId: () => Record<string, GitHubRepoSources>
  holdBatch?: () => Promise<void>
}): RpcClient {
  return {
    sendRequest: async (method, params): Promise<RpcResponse> => {
      const record = isRecord(params) ? params : undefined
      options.sent.push({ method, params: record })
      const repoParam = typeof record?.repo === 'string' ? record.repo : 'id:unknown'
      const repoId = repoParam.replace(/^id:/, '')
      const sources = options.getSourcesByRepoId()[repoId]
      if (method === 'github.listWorkItemsBatch') {
        if (options.holdBatch) {
          await options.holdBatch()
        }
        const queries = Array.isArray(record?.queries)
          ? record.queries.filter((q): q is string => typeof q === 'string')
          : []
        return {
          id: String(options.sent.length),
          ok: true,
          result: {
            results: queries.map(() => ({ items: [] })),
            ...(sources ? { sources } : {})
          }
        }
      }
      if (method === 'github.listWorkItems') {
        return {
          id: String(options.sent.length),
          ok: true,
          result: {
            items: [],
            ...(sources ? { sources } : {})
          }
        }
      }
      return { id: String(options.sent.length), ok: true, result: null }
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

type HarnessModel = {
  githubRepoSources: Record<string, GitHubRepoSources>
  selectedCreateGitHubSources: GitHubRepoSources | undefined
  githubIssueSourceLabel: string
  streamsSettled: boolean
  streamsReading: boolean
  loadTasks: (options?: { silent?: boolean; joinStreams?: boolean }) => Promise<void>
  refreshTaskStreams: (options?: { join?: boolean }) => Promise<void>
}

function createForkHarness(options: {
  hostId: string
  client: RpcClient
  repos: RepoSummary[]
  queryClient?: QueryClient
  initialTab?: TasksTab
}) {
  const queryClient =
    options.queryClient ?? new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const selectedLinearTeamIds = new Set<string>()
  let latest!: HarnessModel
  let setTabState!: (tab: TasksTab) => void
  let setHostState!: (next: { hostId: string; client: RpcClient; repos: RepoSummary[] }) => void

  function Harness() {
    const [host, setHost] = useState({
      hostId: options.hostId,
      client: options.client,
      repos: options.repos
    })
    const [tasksView, setTasksView] = useState<TasksTab>(options.initialTab ?? 'for-you')
    const [items, setItems] = useState<TaskItem[]>([])
    const [githubPages, setGithubPages] = useState<Extract<TaskItem, { provider: 'github' }>[][]>(
      []
    )
    const [githubRepoSources, setGithubRepoSources] = useState<Record<string, GitHubRepoSources>>(
      {}
    )
    const [boundClient, setBoundClient] = useState(host.client)
    if (boundClient !== host.client) {
      setBoundClient(host.client)
      setItems([])
      setGithubRepoSources({})
      setGithubPages([])
    }
    const [selectedRepoIds] = useState<Set<string>>(() => new Set())
    const clientRef = useRef<RpcClient | null>(host.client)
    useLayoutEffect(() => {
      clientRef.current = host.client
    }, [host.client])
    const loadGenerationRef = useRef(0)
    const defaultLinearTeamSelectionRef = useRef<string[] | null>(null)
    const jiraAccountBindingRef = useRef(null)
    const jiraStatusRequestIdRef = useRef(0)

    setTabState = setTasksView
    setHostState = setHost

    const effectiveRepoKey = [...reconcileRepoSelection(host.repos, [...selectedRepoIds])]
      .sort()
      .join('\n')
    const effectiveRepoIds = useMemo(
      () => new Set(effectiveRepoKey ? effectiveRepoKey.split('\n') : []),
      [effectiveRepoKey]
    )
    const repoListEnsureLoaded = useMemo(() => async () => host.repos, [host.repos])
    const resetGitHubItemsState = useMemo(
      () => () => {
        setGithubRepoSources({})
        setGithubPages([])
      },
      []
    )
    const githubKind = tasksView === 'prs' ? ('prs' as const) : ('issues' as const)
    const appliedQuery =
      tasksView === 'for-you' ? '' : `is:${githubKind === 'prs' ? 'pr' : 'issue'} is:open`

    const baseInput = {
      appliedQuery,
      client: host.client,
      clientRef,
      connState: 'connected' as const,
      createRepoId: host.repos[0]?.id ?? null,
      createSource: 'github' as const,
      createTeamId: null,
      defaultLinearTeamSelectionRef,
      effectiveRepoIds,
      githubHasMorePages: false,
      githubKind,
      githubMode: 'items' as const,
      githubPages,
      githubPerRepoLimit: 24,
      githubProjectAvailableSummaryFields: [],
      githubProjectSortOverride: null,
      githubProjectSummaryFields: [],
      githubProjectTable: null,
      githubProjectViews: [],
      githubRepoSources,
      hiddenSources: [] as const,
      hostCapabilities: null,
      hostId: host.hostId,
      hostedRepos: host.repos,
      items,
      jiraAccountBindingRef,
      jiraConnection: DISCONNECTED_JIRA,
      jiraStatusRequestIdRef,
      keepSettings: NOOP,
      linearConnected: false,
      linearFilter: 'all' as const,
      linearOrderBy: 'updated' as const,
      linearTeams: [],
      loadGenerationRef,
      pendingGitHubProjectViewSelection: null,
      provider: 'github' as const,
      repoHostLabels: null,
      repoListEnsureLoaded,
      repos: host.repos,
      reposById: new Map(host.repos.map((repo) => [repo.id, repo])),
      resetGitHubItemsState,
      selectedGitLabTodoRepoId: null,
      selectedHostedRepos: host.repos,
      selectedLinearTeamIds,
      selectedLinearWorkspaceId: null,
      selectedRepoIds,
      serverRepoList: host.repos,
      setError: NOOP,
      setGithubCountedTotalPages: NOOP,
      setGithubPages,
      setGithubRepoSources,
      setGithubSourceErrors: NOOP,
      setGithubSourceFallbacks: NOOP,
      setItems,
      setJiraConnection: NOOP,
      setLinearConnected: NOOP,
      setLinearTeams: NOOP,
      setLinearWorkspaces: NOOP,
      setLoading: NOOP,
      setRefreshing: NOOP,
      setSelectedLinearTeamIds: NOOP,
      setSelectedLinearWorkspaceId: NOOP,
      setTaskListSettled: NOOP,
      taskSort: 'updated' as const,
      taskState: 'open' as const,
      taskStateHydrated: true,
      taskUiReady: true,
      tasksSupported: true,
      tasksView,
      visibleProviders: ['github'] as const,
      workspaceRepos: host.repos
    }

    const providerActions = useMobileTasksProviderLoadActions(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests wire real hooks with a minimal screen-state stub.
      baseInput as unknown as Parameters<typeof useTaskStreams>[0]
    )
    const taskStreamsModel = useTaskStreams(providerActions)
    const listLoading = useMobileTasksTaskListLoading(taskStreamsModel)
    const picker = useMobileTasksPickerProjection(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests supply the slice read by useMobileTasksPickerProjection.
      listLoading as unknown as Parameters<typeof useMobileTasksPickerProjection>[0]
    )

    latest = {
      githubRepoSources: picker.githubRepoSources,
      selectedCreateGitHubSources: picker.selectedCreateGitHubSources,
      githubIssueSourceLabel: picker.githubIssueSourceLabel,
      streamsSettled: taskStreamsModel.streamsSettled,
      streamsReading: taskStreamsModel.streamsReading,
      loadTasks: listLoading.loadTasks,
      refreshTaskStreams: taskStreamsModel.refreshTaskStreams
    }
    return null
  }

  let root: ReactTestRenderer | null = null
  return {
    queryClient,
    model: () => latest,
    setTab: (tab: TasksTab) => {
      act(() => {
        setTabState(tab)
      })
    },
    setHost: (next: { hostId: string; client: RpcClient; repos: RepoSummary[] }) => {
      act(() => {
        setHostState(next)
      })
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

const tick = async () => {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
}

async function flushStreams(model: () => HarnessModel): Promise<void> {
  for (let step = 0; step < 50; step += 1) {
    await tick()
    if (model().streamsSettled && !model().streamsReading) {
      return
    }
  }
  throw new Error('Timed out waiting for task streams to settle')
}

describe('useTaskStreams GitHub fork repo sources on For you (STA-32760)', () => {
  afterEach(() => {
    restoreHook = null
  })

  it('offers upstream and origin choices on For you for real desktop fork payloads with zero extra RPCs across tab switches, preference toggles, and 60s reopens', async () => {
    const sent: RecordedCall[] = []
    let activeSources: GitHubRepoSources = DEFAULT_FORK_SOURCES
    const client = makeClient({
      sent,
      getSourcesByRepoId: () => ({ [FORK_REPO.id]: activeSources })
    })
    const harness = createForkHarness({
      hostId: 'host-a',
      client,
      repos: [FORK_REPO]
    })

    try {
      harness.mount()
      await flushStreams(harness.model)
      // Run the non-GitHub-list loadTasks path (resets paged GitHub state on For you).
      await act(async () => {
        await harness.model().loadTasks()
      })

      expect(sent.filter((call) => call.method === 'github.listWorkItemsBatch')).toHaveLength(1)
      expect(sent.filter((call) => call.method === 'github.listWorkItems')).toHaveLength(0)

      const initialSources = harness.model().selectedCreateGitHubSources
      expect(initialSources).toEqual(DEFAULT_FORK_SOURCES)
      expect(hasGitHubIssueSourceChoice(initialSources)).toBe(true)
      expect(issueSourceSlug(translate, initialSources?.upstreamCandidate)).toBe(
        'upstream-org/orca'
      )
      expect(issueSourceSlug(translate, gitHubOriginSource(initialSources))).toBe('alice/orca')

      // Switching preference to 'origin' and back to 'upstream' keeps both targets available.
      activeSources = ORIGIN_FORK_SOURCES
      await act(async () => {
        await harness.model().refreshTaskStreams()
      })
      expect(harness.model().selectedCreateGitHubSources).toEqual(ORIGIN_FORK_SOURCES)
      expect(hasGitHubIssueSourceChoice(harness.model().selectedCreateGitHubSources)).toBe(true)
      expect(
        issueSourceSlug(translate, gitHubOriginSource(harness.model().selectedCreateGitHubSources))
      ).toBe('alice/orca')

      activeSources = DEFAULT_FORK_SOURCES
      await act(async () => {
        await harness.model().refreshTaskStreams()
      })
      expect(harness.model().selectedCreateGitHubSources).toEqual(DEFAULT_FORK_SOURCES)
      expect(hasGitHubIssueSourceChoice(harness.model().selectedCreateGitHubSources)).toBe(true)

      // Switch to Issues, load its paged list, then return to For you within 60s.
      harness.setTab('issues')
      await act(async () => {
        await harness.model().loadTasks()
      })
      expect(hasGitHubIssueSourceChoice(harness.model().selectedCreateGitHubSources)).toBe(true)
      expect(harness.model().githubIssueSourceLabel).toBe('upstream-org/orca')

      const batchCallsBeforeReturn = sent.filter(
        (call) => call.method === 'github.listWorkItemsBatch'
      ).length
      harness.setTab('for-you')
      await flushStreams(harness.model)
      await act(async () => {
        await harness.model().loadTasks()
      })

      expect(sent.filter((call) => call.method === 'github.listWorkItemsBatch')).toHaveLength(
        batchCallsBeforeReturn
      )
      expect(harness.model().selectedCreateGitHubSources).toEqual(DEFAULT_FORK_SOURCES)
      expect(hasGitHubIssueSourceChoice(harness.model().selectedCreateGitHubSources)).toBe(true)

      // Reopen Tasks on For you within 60s using the warm queryClient: 0 RPCs, fork choice intact.
      const rpcCountBeforeReopen = sent.length
      harness.unmount()
      const reopened = createForkHarness({
        hostId: 'host-a',
        client,
        repos: [FORK_REPO],
        queryClient: harness.queryClient
      })
      try {
        reopened.mount()
        await flushStreams(reopened.model)
        expect(sent).toHaveLength(rpcCountBeforeReopen)
        expect(reopened.model().selectedCreateGitHubSources).toEqual(DEFAULT_FORK_SOURCES)
        expect(hasGitHubIssueSourceChoice(reopened.model().selectedCreateGitHubSources)).toBe(true)
      } finally {
        reopened.unmount()
      }
    } finally {
      harness.unmount()
      harness.queryClient.clear()
    }
  })

  it('isolates fork repo sources across host switches and round-trips originCandidate through taskStreamStorage persistence', async () => {
    const sentA: RecordedCall[] = []
    const sentB: RecordedCall[] = []
    let releaseHostB!: () => void
    const hostBGate = new Promise<void>((resolve) => {
      releaseHostB = resolve
    })
    const clientA = makeClient({
      sent: sentA,
      getSourcesByRepoId: () => ({ [FORK_REPO.id]: DEFAULT_FORK_SOURCES })
    })
    const clientB = makeClient({
      sent: sentB,
      getSourcesByRepoId: () => ({ [FORK_REPO.id]: PLAIN_SOURCES }),
      holdBatch: () => hostBGate
    })
    const harness = createForkHarness({
      hostId: 'host-a',
      client: clientA,
      repos: [FORK_REPO]
    })

    try {
      harness.mount()
      await flushStreams(harness.model)
      expect(hasGitHubIssueSourceChoice(harness.model().selectedCreateGitHubSources)).toBe(true)

      // Switch to host-b (same repo id, non-fork) while host-b's batch RPC is still in flight.
      harness.setHost({ hostId: 'host-b', client: clientB, repos: [FORK_REPO] })
      await tick()
      expect(harness.model().githubRepoSources).toEqual({})
      expect(harness.model().selectedCreateGitHubSources).toBeUndefined()

      // Finish host-b's read: must reflect host-b's plain repo, not host-a's fork.
      releaseHostB()
      await flushStreams(harness.model)
      expect(harness.model().selectedCreateGitHubSources).toEqual(PLAIN_SOURCES)
      expect(hasGitHubIssueSourceChoice(harness.model().selectedCreateGitHubSources)).toBe(false)

      // Switch back to host-a within 60s: warm cache restores host-a's fork choice with 0 extra RPCs.
      const hostACallsBefore = sentA.length
      harness.setHost({ hostId: 'host-a', client: clientA, repos: [FORK_REPO] })
      await flushStreams(harness.model)
      expect(sentA).toHaveLength(hostACallsBefore)
      expect(harness.model().selectedCreateGitHubSources).toEqual(DEFAULT_FORK_SOURCES)
      expect(hasGitHubIssueSourceChoice(harness.model().selectedCreateGitHubSources)).toBe(true)
    } finally {
      harness.unmount()
      harness.queryClient.clear()
    }

    // Persisted cache round-trip (strip + dataSchema) preserves originCandidate and prefers the freshest stream.
    let releaseLive!: () => void
    const liveGate = new Promise<void>((resolve) => {
      releaseLive = resolve
    })
    const sentRestored: RecordedCall[] = []
    const liveClient = makeClient({
      sent: sentRestored,
      getSourcesByRepoId: () => ({ [FORK_REPO.id]: DEFAULT_FORK_SOURCES }),
      holdBatch: () => liveGate
    })
    const forYouGitHubStreams = taskStreams({
      tab: 'for-you',
      state: 'open',
      sources: ['github'],
      searchText: '',
      repoKey: '',
      gitlabInbox: null,
      jiraSite: null,
      linearWorkspace: null,
      linearTeamKey: ''
    })
    const roundTripStored = (snapshot: TaskListSnapshot): TaskListSnapshot => {
      const persist = taskStreamStorage.persist!
      const stripped = persist.strip ? persist.strip(snapshot) : snapshot
      const parsed = persist.dataSchema.safeParse(JSON.parse(JSON.stringify(stripped)))
      expect(parsed.success).toBe(true)
      return parsed.data!
    }
    restoreHook = async (queryClient) => {
      const olderSnapshot = roundTripStored({
        items: [],
        github: {
          sources: { [FORK_REPO.id]: DEFAULT_FORK_SOURCES },
          sourceErrors: [],
          sourceFallbacks: [],
          countedTotalPages: null
        }
      })
      const newerSnapshot = roundTripStored({
        items: [],
        github: {
          sources: { [FORK_REPO.id]: ORIGIN_FORK_SOURCES },
          sourceErrors: [],
          sourceFallbacks: [],
          countedTotalPages: null
        }
      })
      queryClient.setQueryData(
        taskStreamKey('host-restored', forYouGitHubStreams[0]!.params),
        olderSnapshot,
        { updatedAt: 1_000 }
      )
      queryClient.setQueryData(
        taskStreamKey('host-restored', forYouGitHubStreams[2]!.params),
        newerSnapshot,
        { updatedAt: 2_000 }
      )
    }

    const restoredHarness = createForkHarness({
      hostId: 'host-restored',
      client: liveClient,
      repos: [FORK_REPO]
    })
    try {
      restoredHarness.mount()
      await tick()
      expect(restoredHarness.model().selectedCreateGitHubSources).toEqual(ORIGIN_FORK_SOURCES)
      expect(hasGitHubIssueSourceChoice(restoredHarness.model().selectedCreateGitHubSources)).toBe(
        true
      )
      releaseLive()
      await flushStreams(restoredHarness.model)
      expect(restoredHarness.model().selectedCreateGitHubSources).toEqual(DEFAULT_FORK_SOURCES)
    } finally {
      restoredHarness.unmount()
      restoredHarness.queryClient.clear()
    }

    // Legacy desktop compatibility (omits originCandidate), explicit null origin, and GHES host distinction.
    expect(
      hasGitHubIssueSourceChoice({
        issues: { owner: 'upstream-org', repo: 'orca' },
        prs: { owner: 'alice', repo: 'orca' },
        upstreamCandidate: { owner: 'upstream-org', repo: 'orca' }
      })
    ).toBe(true)
    expect(
      hasGitHubIssueSourceChoice({
        issues: { owner: 'upstream-org', repo: 'orca' },
        prs: { owner: 'alice', repo: 'orca' },
        originCandidate: null,
        upstreamCandidate: { owner: 'upstream-org', repo: 'orca' }
      })
    ).toBe(false)
    expect(
      hasGitHubIssueSourceChoice({
        issues: { owner: 'org', repo: 'orca', host: 'github.com' },
        prs: { owner: 'org', repo: 'orca', host: 'github.com' },
        originCandidate: { owner: 'org', repo: 'orca', host: 'ghes.example.com' },
        upstreamCandidate: { owner: 'org', repo: 'orca', host: 'github.com' }
      })
    ).toBe(true)
    expect(
      hasGitHubIssueSourceChoice({
        issues: { owner: 'org', repo: 'orca' },
        prs: { owner: 'org', repo: 'orca' },
        originCandidate: { owner: 'Org', repo: 'Orca', host: 'github.com' },
        upstreamCandidate: { owner: 'org', repo: 'orca' }
      })
    ).toBe(false)
  })
})
