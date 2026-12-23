import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { useRef, useState } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { describe, expect, it, vi } from 'vitest'
import { GITHUB_EXACT_WORK_ITEM_TARGET_RUNTIME_CAPABILITY } from '../../../../src/shared/source-control/runtime/source-control-runtime-capabilities'
import type * as HostQueryPersistence from '../../query/host-query-persistence'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { RpcResponse } from '../../transport/rpc/rpc-wire-types'
import { useMobileTasksSelection } from '../item-detail/github-task-identity'
import { useMobileTasksGithubReplyMergeActions } from '../item-detail/use-mobile-tasks-github-reply-merge-actions'
import { useMobileTasksGitlabGithubStatusActions } from '../item-detail/use-mobile-tasks-gitlab-github-status-actions'
import type { RepoSummary } from '../mobile-tasks-provider-detail-types'
import type { TaskItem } from '../mobile-tasks-project-workspace-types'
import { useMobileTasksProjectFileMergeActions } from '../project-board/use-mobile-tasks-project-file-merge-actions'
import { useMobileTasksMutation } from '../project-board/use-mobile-tasks-workspace-and-project-state'
import { taskListKey } from '../screen-state/task-query-storage'
import { forYouSections } from './task-entries'
import type { TasksTab, TaskState } from './task-view'
import { useMobileTasksProviderLoadActions } from './use-mobile-tasks-provider-load-actions'
import { useMobileTasksTaskListLoading } from './use-mobile-tasks-task-list-loading'
import { useTaskStreams } from './use-task-streams'

vi.mock('react-native', () => ({}))
vi.mock('../../platform/haptics/haptics', () => ({
  triggerError: () => {},
  triggerSuccess: () => {}
}))
vi.mock('../../query/host-query-persistence', async (importOriginal) => ({
  ...(await importOriginal<typeof HostQueryPersistence>()),
  restoreStoredHostQueries: async () => {}
}))

const NOOP = () => {}
const DISCONNECTED_JIRA = { connected: false, sites: [], selection: null, credentialError: null }
const GITHUB_REPO: RepoSummary = {
  id: 'repo-1',
  displayName: 'app',
  path: '/work/app',
  kind: 'git'
}

type GitHubTestRecord = {
  id: string
  type: 'issue' | 'pr'
  number: number
  title: string
  state: 'open' | 'closed' | 'merged'
  url: string
  labels: string[]
  updatedAt: string
  author: string
  assignedToMe: boolean
  reviewRequested?: boolean
}

const STATIC_HARNESS_STUBS = {
  activeGitHubProjectHost: 'github.com',
  beginFileLoad: () => ({ canPublish: () => false, finish: NOOP }),
  connState: 'connected' as const,
  detailPayload: null,
  expandedPrFilePath: null,
  findProjectRowRepo: () => GITHUB_REPO,
  githubMode: 'items' as const,
  hiddenSources: [] as const,
  hostCapabilities: null,
  hostId: 'host-1',
  isProjectRowOpen: () => false,
  itemReplyDrafts: {},
  jiraConnection: DISCONNECTED_JIRA,
  keepSettings: NOOP,
  linearConnected: false,
  linearFilter: 'all' as const,
  linearOrderBy: 'updated' as const,
  patchOpenProjectRowDetail: NOOP,
  prFileCommentDrafts: {},
  prFileContents: {},
  projectMutating: false,
  projectRowDetail: null,
  provider: 'github' as const,
  reportProjectRowError: NOOP,
  requestDetailRefresh: NOOP,
  selectedGitLabTodoRepoId: null,
  selectedLinearWorkspaceId: null,
  setDetailPayload: NOOP,
  setExpandedPrFilePath: NOOP,
  setGithubCountedTotalPages: NOOP,
  setGithubProjectTable: NOOP,
  setGithubRepoSources: NOOP,
  setGithubSourceErrors: NOOP,
  setGithubSourceFallbacks: NOOP,
  setItemAddAssigneesDraft: NOOP,
  setItemAddLabelsDraft: NOOP,
  setItemRemoveAssigneesDraft: NOOP,
  setItemRemoveLabelsDraft: NOOP,
  setItemReplyDrafts: NOOP,
  setJiraConnection: NOOP,
  setLinearConnected: NOOP,
  setLinearTeams: NOOP,
  setLinearWorkspaces: NOOP,
  setPrFileCommentDrafts: NOOP,
  setPrFileContents: NOOP,
  setProjectMutating: NOOP,
  setProjectRowDetailError: NOOP,
  setProjectRowItem: NOOP,
  setSelectedLinearTeamIds: NOOP,
  setSelectedLinearWorkspaceId: NOOP,
  setTaskListSettled: NOOP,
  taskStateHydrated: true,
  taskUiReady: true,
  tasksSupported: true,
  gitlabMissing: false
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null

const tick = async () => {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
}

const makeGitHubRecord = (
  number: number,
  state: 'open' | 'closed' | 'merged',
  overrides: Partial<GitHubTestRecord> = {}
): GitHubTestRecord => {
  const type = overrides.type ?? 'issue'
  return {
    id: `${type}:${number}`,
    type,
    number,
    title: `Item #${number}`,
    state,
    url: `https://github.com/acme/app/${type === 'pr' ? 'pull' : 'issues'}/${number}`,
    labels: [],
    updatedAt: '2026-12-20T00:00:00Z',
    author: 'alice',
    assignedToMe: false,
    ...overrides
  }
}

function createStateAwareSyncHarness(options?: {
  deferGitHubUpdate?: 'before-commit' | 'after-commit'
  deferGitHubMerge?: 'after-commit'
  deferGitLabUpdate?: 'after-commit'
  includeGitLab?: boolean
  extraRecords?: GitHubTestRecord[]
}) {
  const sent: { method: string; params: Record<string, unknown> | undefined }[] = []
  let holdGitHubBatch = false
  const pendingGitHubBatch: (() => void)[] = []
  let holdGitHubList = false
  const pendingGitHubList: (() => void)[] = []
  const githubRecords: GitHubTestRecord[] = [
    makeGitHubRecord(42, 'open', { title: 'Fix mobile sync', labels: ['bug'], assignedToMe: true }),
    makeGitHubRecord(99, 'closed', {
      title: 'Previously closed issue',
      labels: ['bug'],
      updatedAt: '2026-12-19T00:00:00Z',
      assignedToMe: true
    }),
    makeGitHubRecord(7, 'open', {
      type: 'pr',
      title: 'Ship task sync',
      updatedAt: '2026-12-20T01:00:00Z',
      reviewRequested: true
    }),
    ...(options?.extraRecords ?? [])
  ]
  let gitlabIssueState: 'opened' | 'closed' = 'opened'
  let pendingGitHubUpdate: (() => void) | null = null
  let pendingGitHubMerge: (() => void) | null = null
  let pendingGitLabUpdate: (() => void) | null = null

  const queryGitHub = (query: string) =>
    githubRecords.filter(
      (r) =>
        (!query.includes('is:issue') || r.type === 'issue') &&
        (!query.includes('is:pr') || r.type === 'pr') &&
        (!query.includes('is:open') || r.state === 'open') &&
        (!query.includes('is:closed') || r.state === 'closed') &&
        (!query.includes('is:merged') || r.state === 'merged') &&
        (!query.includes('label:bug') || r.labels.includes('bug')) &&
        (!query.includes('assignee:@me') || r.assignedToMe) &&
        (!query.includes('review-requested:@me') || Boolean(r.reviewRequested)) &&
        (!query.includes('author:@me') || r.type === 'pr')
    )

  const client: RpcClient = {
    sendRequest: async (method, params): Promise<RpcResponse> => {
      const record = isRecord(params) ? params : undefined
      sent.push({ method, params: record })
      const id = String(sent.length)
      if (method === 'status.get') {
        return {
          id,
          ok: true,
          result: {
            runtimeId: 'runtime-1',
            hostDescriptor: { installationId: 'install-1' },
            capabilities: [GITHUB_EXACT_WORK_ITEM_TARGET_RUNTIME_CAPABILITY]
          }
        }
      }
      if (method === 'github.listWorkItemsBatch') {
        if (holdGitHubBatch) {
          await new Promise<void>((resolve) => {
            pendingGitHubBatch.push(resolve)
          })
        }
        const queries = Array.isArray(record?.queries)
          ? record.queries.filter((q): q is string => typeof q === 'string')
          : []
        return {
          id,
          ok: true,
          result: { results: queries.map((query) => ({ items: queryGitHub(query) })) }
        }
      }
      if (method === 'github.listWorkItems') {
        if (holdGitHubList) {
          await new Promise<void>((resolve) => {
            pendingGitHubList.push(resolve)
          })
        }
        const query = typeof record?.query === 'string' ? record.query : ''
        return { id, ok: true, result: { items: queryGitHub(query) } }
      }
      if (method === 'github.countWorkItems') {
        return { id, ok: true, result: 1 }
      }
      if (method === 'github.updateIssue') {
        const applyUpdate = () => {
          const number = typeof record?.number === 'number' ? record.number : -1
          const updates = isRecord(record?.updates) ? record.updates : {}
          const target = githubRecords.find(
            (item) => item.type === 'issue' && item.number === number
          )
          if (target) {
            if (updates.state === 'closed' || updates.state === 'open') {
              target.state = updates.state
            }
            if (typeof updates.title === 'string') {
              target.title = updates.title
            }
          }
        }
        if (options?.deferGitHubUpdate === 'after-commit') {
          applyUpdate()
          await new Promise<void>((resolve) => {
            pendingGitHubUpdate = resolve
          })
        } else if (options?.deferGitHubUpdate === 'before-commit') {
          await new Promise<void>((resolve) => {
            pendingGitHubUpdate = resolve
          })
          applyUpdate()
        } else {
          applyUpdate()
        }
        return { id, ok: true, result: { ok: true } }
      }
      if (method === 'github.mergePR') {
        const prNumber = typeof record?.prNumber === 'number' ? record.prNumber : -1
        const target = githubRecords.find((item) => item.type === 'pr' && item.number === prNumber)
        if (target) {
          target.state = 'merged'
        }
        if (options?.deferGitHubMerge === 'after-commit') {
          await new Promise<void>((resolve) => {
            pendingGitHubMerge = resolve
          })
        }
        return { id, ok: true, result: { ok: true } }
      }
      if (method === 'gitlab.listWorkItems') {
        const matches = record?.state === gitlabIssueState
        return {
          id,
          ok: true,
          result: {
            items: matches
              ? [
                  {
                    id: 'gl-1',
                    type: 'issue',
                    number: 11,
                    title: 'GitLab cross-tab issue',
                    state: gitlabIssueState,
                    url: 'https://gitlab.com/acme/app/-/issues/11',
                    labels: [],
                    updatedAt: '2026-12-20T00:00:00Z',
                    author: 'alice'
                  }
                ]
              : []
          }
        }
      }
      if (method === 'gitlab.todos') {
        return {
          id,
          ok: true,
          result:
            gitlabIssueState === 'opened'
              ? [
                  {
                    id: 77,
                    actionName: 'assigned',
                    targetType: 'Issue',
                    targetIid: 11,
                    targetTitle: 'GitLab cross-tab issue',
                    targetUrl: 'https://gitlab.com/acme/app/-/issues/11',
                    projectPath: 'acme/app',
                    updatedAt: '2026-12-20T00:00:00Z'
                  }
                ]
              : []
        }
      }
      if (method === 'gitlab.updateIssue') {
        const updates = isRecord(record?.updates) ? record.updates : {}
        if (updates.state === 'closed' || updates.state === 'opened') {
          gitlabIssueState = updates.state
        }
        if (options?.deferGitLabUpdate === 'after-commit') {
          await new Promise<void>((resolve) => {
            pendingGitLabUpdate = resolve
          })
        }
        return { id, ok: true, result: { ok: true } }
      }
      return { id, ok: true, result: null }
    },
    subscribe: () => NOOP,
    updateTerminalSubscriptionViewport: NOOP,
    getState: () => 'connected',
    getGeneration: () => 1,
    getReconnectAttempt: () => 0,
    getLastConnectedAt: () => 0,
    onStateChange: () => NOOP,
    notifyForeground: NOOP,
    close: NOOP
  }

  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const repos = [GITHUB_REPO]
  const selectedRepoIds = new Set([GITHUB_REPO.id])
  const selectedLinearTeamIds = new Set<string>()
  const repoListEnsureLoaded = async () => repos
  let latest!: ReturnType<typeof useHarness>
  let setTabState!: (tab: TasksTab, state?: TaskState, customQuery?: string | null) => void

  function useHarness() {
    const [tasksView, setTasksView] = useState<TasksTab>('for-you')
    const [taskState, setTaskState] = useState<TaskState>('open')
    const [customQuery, setCustomQuery] = useState<string | null>(null)
    const [items, setItems] = useState<TaskItem[]>([])
    const [githubPages, setGithubPages] = useState<Extract<TaskItem, { provider: 'github' }>[][]>(
      []
    )
    const [error, setError] = useState('')
    const [loading, setLoading] = useState(false)
    const [refreshing, setRefreshing] = useState(false)
    const clientRef = useRef<RpcClient | null>(client)
    const loadGenerationRef = useRef(0)
    const defaultLinearTeamSelectionRef = useRef<string[] | null>(null)
    const jiraAccountBindingRef = useRef(null)
    const jiraStatusRequestIdRef = useRef(0)
    const mutation = useMobileTasksMutation()
    const selection = useMobileTasksSelection(client, () => null, NOOP)
    setTabState = (tab, state = 'open', queryOverride = null) => {
      setTasksView(tab)
      setTaskState(state)
      setCustomQuery(queryOverride)
    }

    const githubKind = tasksView === 'prs' ? ('prs' as const) : ('issues' as const)
    const appliedQuery =
      customQuery ??
      (tasksView === 'for-you' ? '' : `is:${githubKind === 'prs' ? 'pr' : 'issue'} is:${taskState}`)

    const baseInput = {
      ...STATIC_HARNESS_STUBS,
      ...mutation,
      ...selection,
      appliedQuery,
      client,
      clientRef,
      defaultLinearTeamSelectionRef,
      effectiveRepoIds: selectedRepoIds,
      githubKind,
      githubPages,
      items,
      jiraAccountBindingRef,
      jiraStatusRequestIdRef,
      loadGenerationRef,
      loading,
      refreshing,
      repoListEnsureLoaded,
      resetGitHubItemsState: () => setGithubPages([]),
      selectedLinearTeamIds,
      selectedRepoIds,
      serverRepoList: repos,
      setError,
      setGithubPages,
      setItems,
      setLoading,
      setRefreshing,
      taskState,
      tasksView,
      visibleProviders: options?.includeGitLab
        ? (['github', 'gitlab'] as const)
        : (['github'] as const)
    }

    const providerActions = useMobileTasksProviderLoadActions(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests wire real hooks with a minimal screen-state stub.
      baseInput as unknown as Parameters<typeof useTaskStreams>[0]
    )
    const taskStreams = useTaskStreams(providerActions)
    const listLoading = useMobileTasksTaskListLoading(taskStreams)
    const patchedModel = { ...listLoading, setItems: taskStreams.patchTaskItems }
    const fileMerge = useMobileTasksProjectFileMergeActions(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests supply the slice read by mutation action hooks.
      patchedModel as unknown as Parameters<typeof useMobileTasksProjectFileMergeActions>[0]
    )
    const statusActions = useMobileTasksGitlabGithubStatusActions(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests supply the slice read by GitLab/GitHub status actions.
      { ...patchedModel, ...fileMerge } as unknown as Parameters<
        typeof useMobileTasksGitlabGithubStatusActions
      >[0]
    )
    const replyMerge = useMobileTasksGithubReplyMergeActions(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests supply the slice read by reply/merge actions.
      { ...patchedModel, ...statusActions } as unknown as Parameters<
        typeof useMobileTasksGithubReplyMergeActions
      >[0]
    )
    return {
      ...taskStreams,
      ...listLoading,
      ...fileMerge,
      ...statusActions,
      ...replyMerge,
      githubPages,
      setGithubPages,
      loading,
      refreshing,
      error
    }
  }

  function Harness() {
    latest = useHarness()
    return null
  }

  let root: ReactTestRenderer | null = null
  const flush = async (): Promise<void> => {
    for (let step = 0; step < 50; step += 1) {
      await tick()
      if (
        latest.taskStateHydrated &&
        latest.streamsSettled &&
        !latest.streamsReading &&
        !latest.loading &&
        !latest.refreshing
      ) {
        return
      }
    }
    throw new Error('Timed out waiting for task streams and list loads to settle')
  }

  const releaseAll = async (pending: (() => void)[], clear: () => void) => {
    clear()
    await act(async () => {
      for (const resolve of pending.splice(0)) {
        resolve()
      }
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
  }

  const resolveDeferred = async (getAndClear: () => (() => void) | null) => {
    await act(async () => {
      getAndClear()?.()
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
  }
  const startMutation = async (run: () => Promise<void>) => {
    let promise!: Promise<void>
    act(() => {
      promise = run()
    })
    await tick()
    return { promise }
  }
  const finishMutation = async (pending: { promise: Promise<void> }) => {
    await act(async () => {
      await pending.promise
    })
  }

  return {
    sent,
    queryClient,
    model: () => latest,
    flush,
    startMutation,
    finishMutation,
    streamItems: () => latest.streamRows.flatMap((row) => row.items),
    forYouTitles: () => {
      const sections = forYouSections(latest.streamRows, '')
      return [...sections.review, ...sections.mine, ...sections.assigned].map((item) => item.title)
    },
    cachedListItems: (kind: 'issues' | 'prs', query: string) =>
      queryClient.getQueryData<{ items: TaskItem[] }>(
        taskListKey('host-1', { provider: 'github', kind, query, repos: GITHUB_REPO.id })
      )?.items,
    setHoldGitHubBatch: (hold: boolean) => {
      holdGitHubBatch = hold
    },
    releaseGitHubBatch: () => releaseAll(pendingGitHubBatch, () => (holdGitHubBatch = false)),
    setHoldGitHubList: (hold: boolean) => {
      holdGitHubList = hold
    },
    releaseGitHubList: () => releaseAll(pendingGitHubList, () => (holdGitHubList = false)),
    setTabOnly: (tab: TasksTab, state: TaskState = 'open', queryOverride: string | null = null) => {
      act(() => setTabState(tab, state, queryOverride))
    },
    resolveGitHubUpdate: () =>
      resolveDeferred(() => {
        const fn = pendingGitHubUpdate
        pendingGitHubUpdate = null
        return fn
      }),
    resolveGitHubMerge: () =>
      resolveDeferred(() => {
        const fn = pendingGitHubMerge
        pendingGitHubMerge = null
        return fn
      }),
    resolveGitLabUpdate: () =>
      resolveDeferred(() => {
        const fn = pendingGitLabUpdate
        pendingGitLabUpdate = null
        return fn
      }),
    switchTab: async (
      tab: TasksTab,
      state: TaskState = 'open',
      queryOverride: string | null = null
    ) => {
      act(() => setTabState(tab, state, queryOverride))
      await flush()
      if (tab !== 'for-you') {
        await act(async () => {
          await latest.loadTasks()
        })
      }
      await flush()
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

const hasGitHubNumber = (items: readonly TaskItem[] | undefined, number: number): boolean =>
  Boolean(items?.some((item) => item.provider === 'github' && item.source.number === number))

const hasGitLabNumber = (items: readonly TaskItem[], number: number): boolean =>
  items.some((item) => item.provider === 'gitlab' && item.source.number === number)

function requireGitHubItem(items: readonly TaskItem[], number: number) {
  const item = items.find((entry) => entry.provider === 'github' && entry.source.number === number)
  if (item?.provider !== 'github') {
    throw new Error(`Expected GitHub item #${number}`)
  }
  return item
}

function requireGitLabItem(items: readonly TaskItem[], number: number) {
  const item = items.find((entry) => entry.provider === 'gitlab' && entry.source.number === number)
  if (item?.provider !== 'gitlab') {
    throw new Error(`Expected GitLab item #${number}`)
  }
  return item
}

describe('state-aware late mutation sync (STA-32889)', () => {
  it('keeps a just-closed GitHub issue in Closed without extra RPCs and preserves Open cache timestamp age', async () => {
    const harness = createStateAwareSyncHarness({ deferGitHubUpdate: 'after-commit' })
    try {
      harness.mount()
      await harness.flush()
      expect(harness.forYouTitles()).toContain('Fix mobile sync')

      await harness.switchTab('issues', 'open')
      const openListKey = taskListKey('host-1', {
        provider: 'github',
        kind: 'issues',
        query: 'is:issue is:open',
        repos: GITHUB_REPO.id
      })
      // Stamp an older read time to confirm cache removal advances by +1ms rather than Date.now().
      const oldReadAt = 1_700_000_000_000
      const openSnapshot = harness.queryClient.getQueryData(openListKey)
      harness.queryClient.setQueryData(openListKey, openSnapshot, { updatedAt: oldReadAt })

      const openIssue = requireGitHubItem(harness.model().items, 42)
      act(() => harness.model().setActionItem(openIssue))
      const closePromise = await harness.startMutation(() =>
        harness.model().toggleGitHubStatus(openIssue)
      )

      await harness.switchTab('issues', 'closed')
      expect(hasGitHubNumber(harness.model().items, 42)).toBe(true)

      harness.sent.length = 0
      await harness.resolveGitHubUpdate()
      await harness.finishMutation(closePromise)
      await harness.flush()

      expect(hasGitHubNumber(harness.model().items, 42)).toBe(true)
      expect(hasGitHubNumber(harness.cachedListItems('issues', 'is:issue is:closed'), 42)).toBe(
        true
      )
      expect(hasGitHubNumber(harness.cachedListItems('issues', 'is:issue is:open'), 42)).toBe(false)
      expect(harness.queryClient.getQueryState(openListKey)?.dataUpdatedAt).toBe(oldReadAt + 1)
      // Closed already reflected #42 in its closed state, so no redundant GitHub list RPC should fire.
      expect(harness.sent.some((call) => call.method === 'github.listWorkItems')).toBe(false)

      harness.setHoldGitHubBatch(true)
      harness.setTabOnly('for-you')
      expect(harness.forYouTitles()).not.toContain('Fix mobile sync')
      await harness.releaseGitHubBatch()
      await harness.flush()
    } finally {
      harness.unmount()
      harness.queryClient.clear()
    }
  })

  it('keeps a just-reopened GitHub issue in Open and For you when its late save reply arrives', async () => {
    const harness = createStateAwareSyncHarness({ deferGitHubUpdate: 'after-commit' })
    try {
      harness.mount()
      await harness.flush()

      await harness.switchTab('issues', 'closed')
      const closedIssue = requireGitHubItem(harness.model().items, 99)
      act(() => harness.model().setActionItem(closedIssue))
      const reopenPromise = await harness.startMutation(() =>
        harness.model().toggleGitHubStatus(closedIssue)
      )

      await harness.switchTab('issues', 'open')
      expect(hasGitHubNumber(harness.model().items, 99)).toBe(true)

      await harness.resolveGitHubUpdate()
      await harness.finishMutation(reopenPromise)
      await harness.flush()

      expect(hasGitHubNumber(harness.model().items, 99)).toBe(true)
      expect(hasGitHubNumber(harness.cachedListItems('issues', 'is:issue is:open'), 99)).toBe(true)
      expect(hasGitHubNumber(harness.cachedListItems('issues', 'is:issue is:closed'), 99)).toBe(
        false
      )

      await harness.switchTab('for-you')
      expect(harness.forYouTitles()).toContain('Previously closed issue')
    } finally {
      harness.unmount()
      harness.queryClient.clear()
    }
  })

  it('keeps a merged PR in Merged, preserves unfiltered label:bug lists, and skips unrelated PR reloads', async () => {
    const harness = createStateAwareSyncHarness({
      deferGitHubMerge: 'after-commit',
      deferGitHubUpdate: 'after-commit'
    })
    try {
      harness.mount()
      await harness.flush()

      await harness.switchTab('prs', 'open')
      const openPr = requireGitHubItem(harness.model().items, 7)
      const mergePromise = await harness.startMutation(() =>
        harness.model().mergeHostedReview(openPr, 'squash')
      )

      await harness.switchTab('prs', 'merged')
      expect(hasGitHubNumber(harness.model().items, 7)).toBe(true)

      await harness.resolveGitHubMerge()
      await harness.finishMutation(mergePromise)
      await harness.flush()
      expect(hasGitHubNumber(harness.model().items, 7)).toBe(true)
      expect(hasGitHubNumber(harness.cachedListItems('prs', 'is:pr is:merged'), 7)).toBe(true)
      expect(hasGitHubNumber(harness.cachedListItems('prs', 'is:pr is:open'), 7)).toBe(false)
      await harness.switchTab('for-you')
      expect(harness.forYouTitles()).not.toContain('Ship task sync')

      // Editing issue metadata then switching to PRs must not fire a redundant PR list fetch.
      await harness.switchTab('issues', 'open')
      const openIssue = requireGitHubItem(harness.model().items, 42)
      act(() => harness.model().setActionItem(openIssue))
      const metaPromise = await harness.startMutation(() =>
        harness.model().updateGitHubIssueMetadata(openIssue, { title: 'Updated sync' })
      )
      await harness.switchTab('prs', 'open')
      harness.sent.length = 0
      await harness.resolveGitHubUpdate()
      await harness.finishMutation(metaPromise)
      await harness.flush()
      expect(harness.sent.some((call) => call.method === 'github.listWorkItems')).toBe(false)

      // Closing #42 while switching to an unfiltered custom search (`label:bug`) must not strip #42.
      await harness.switchTab('issues', 'open')
      const issue42 = requireGitHubItem(harness.model().items, 42)
      act(() => harness.model().setActionItem(issue42))
      const closePromise = await harness.startMutation(() =>
        harness.model().toggleGitHubStatus(issue42)
      )

      await harness.switchTab('issues', 'open', 'label:bug')
      expect(hasGitHubNumber(harness.model().items, 42)).toBe(true)

      await harness.resolveGitHubUpdate()
      await harness.finishMutation(closePromise)
      await harness.flush()
      expect(hasGitHubNumber(harness.model().items, 42)).toBe(true)
      expect(hasGitHubNumber(harness.cachedListItems('issues', 'label:bug'), 42)).toBe(true)
    } finally {
      harness.unmount()
      harness.queryClient.clear()
    }
  })

  it('refreshes Closed cleanly when switched before close commits or while Closed is still unloaded', async () => {
    const extraClosed = Array.from({ length: 36 }, (_, index) =>
      makeGitHubRecord(200 + index, 'closed', { updatedAt: '2026-12-18T00:00:00Z' })
    )
    const harness = createStateAwareSyncHarness({
      deferGitHubUpdate: 'before-commit',
      extraRecords: [
        makeGitHubRecord(10, 'open', {
          title: 'Open page-2 issue',
          updatedAt: '2026-12-10T00:00:00Z'
        }),
        ...extraClosed
      ]
    })
    try {
      harness.mount()
      await harness.flush()

      await harness.switchTab('issues', 'open')
      const openIssue = requireGitHubItem(harness.model().items, 42)
      const openPage2 = requireGitHubItem(harness.model().items, 10)
      act(() => harness.model().setGithubPages([[openIssue], [openPage2]]))
      act(() => harness.model().setActionItem(openIssue))

      const closePromise = await harness.startMutation(() =>
        harness.model().toggleGitHubStatus(openIssue)
      )

      // Switch to an unloaded Closed tab with its initial load held; Open's rows & page 2 are still in state.
      harness.setHoldGitHubList(true)
      harness.setTabOnly('issues', 'closed')
      const initialClosedLoad = await harness.startMutation(() => harness.model().loadTasks())
      expect(harness.model().loading).toBe(true)
      expect(harness.model().refreshing).toBe(false)

      // Close settles while Closed is still unloaded: must NOT set refreshing alongside loading or splice Open rows/pages.
      await harness.resolveGitHubUpdate()
      await harness.finishMutation(closePromise)
      expect(harness.model().loading).toBe(true)
      expect(harness.model().refreshing).toBe(false)

      await harness.releaseGitHubList()
      await harness.finishMutation(initialClosedLoad)
      await harness.flush()
      expect(hasGitHubNumber(harness.model().items, 42)).toBe(true)
      expect(hasGitHubNumber(harness.model().items, 10)).toBe(false)
      expect(harness.model().githubPages).toHaveLength(1)
    } finally {
      harness.unmount()
      harness.queryClient.clear()
    }
  })

  it('preserves GitLab items across Open and Closed filters when a late status reply arrives', async () => {
    const harness = createStateAwareSyncHarness({
      includeGitLab: true,
      deferGitLabUpdate: 'after-commit'
    })
    try {
      harness.mount()
      await harness.flush()

      await harness.switchTab('issues', 'open')
      const openGitLab = requireGitLabItem(harness.streamItems(), 11)
      const closePromise = await harness.startMutation(() =>
        harness.model().toggleGitLabStatus(openGitLab)
      )

      await harness.switchTab('issues', 'closed')
      expect(hasGitLabNumber(harness.streamItems(), 11)).toBe(true)

      await harness.resolveGitLabUpdate()
      await harness.finishMutation(closePromise)
      expect(hasGitLabNumber(harness.streamItems(), 11)).toBe(true)
      await harness.flush()
      expect(hasGitLabNumber(harness.streamItems(), 11)).toBe(true)
      await harness.switchTab('for-you')
      expect(harness.forYouTitles()).not.toContain('GitLab cross-tab issue')

      await harness.switchTab('issues', 'closed')
      const closedGitLab = requireGitLabItem(harness.streamItems(), 11)
      const reopenPromise = await harness.startMutation(() =>
        harness.model().toggleGitLabStatus(closedGitLab)
      )

      await harness.switchTab('issues', 'open')
      expect(hasGitLabNumber(harness.streamItems(), 11)).toBe(true)

      await harness.resolveGitLabUpdate()
      await harness.finishMutation(reopenPromise)
      expect(hasGitLabNumber(harness.streamItems(), 11)).toBe(true)
      await harness.flush()
      expect(hasGitLabNumber(harness.streamItems(), 11)).toBe(true)
    } finally {
      harness.unmount()
      harness.queryClient.clear()
    }
  })
})
