import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { useCallback, useEffect, useRef, useState } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { describe, expect, it, vi } from 'vitest'
import type { TaskProvider } from '../../../../src/shared/work-items/task-providers'
import { GITHUB_EXACT_WORK_ITEM_TARGET_RUNTIME_CAPABILITY } from '../../../../src/shared/source-control/runtime/source-control-runtime-capabilities'
import type * as HostQueryPersistence from '../../query/host-query-persistence'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { RpcResponse } from '../../transport/rpc/rpc-wire-types'
import { useMobileTasksSelection } from '../item-detail/github-task-identity'
import type { RepoSummary } from '../mobile-tasks-provider-detail-types'
import type { TaskItem } from '../mobile-tasks-project-workspace-types'
import type { GitHubProjectRow } from '../mobile-tasks-view-state-types'
import { useMobileTasksProjectFileMergeActions } from '../project-board/use-mobile-tasks-project-file-merge-actions'
import { useMobileTasksProjectMetadataActions } from '../project-board/use-mobile-tasks-project-metadata-actions'
import { useMobileTasksProjectReviewCheckActions } from '../project-board/use-mobile-tasks-project-review-check-actions'
import { useMobileTasksProjectThreadReplyActions } from '../project-board/use-mobile-tasks-project-thread-reply-actions'
import { useMobileTasksProjectWorkspaceCommentActions } from '../project-board/use-mobile-tasks-project-workspace-comment-actions'
import { useMobileTasksWorkspaceAndProjectState } from '../project-board/use-mobile-tasks-workspace-and-project-state'
import { useMobileTasksLinearItemActions } from '../providers/linear/use-mobile-tasks-linear-item-actions'
import { forYouSections } from './task-entries'
import type { TaskState, TasksView } from './task-view'
import { useMobileTasksProviderLoadActions } from './use-mobile-tasks-provider-load-actions'
import { useMobileTasksTaskListLoading } from './use-mobile-tasks-task-list-loading'
import { useTaskStreams } from './use-task-streams'

vi.mock('react-native', () => ({}))
vi.mock('../../platform/haptics/haptics', () => ({
  triggerError: () => {},
  triggerSuccess: () => {}
}))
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

const NOOP = () => {}
const NOOP_SETTERS = {
  setDetailPayload: NOOP,
  setExpandedPrFilePath: NOOP,
  setGithubCountedTotalPages: NOOP,
  setGithubPages: NOOP,
  setGithubProjectTable: NOOP,
  setGithubRepoSources: NOOP,
  setGithubSourceErrors: NOOP,
  setGithubSourceFallbacks: NOOP,
  setItemReplyDrafts: NOOP,
  setJiraConnection: NOOP,
  setLinearCommentDraft: NOOP,
  setLinearConnected: NOOP,
  setLinearTeams: NOOP,
  setLinearWorkspaces: NOOP,
  setPrFileCommentDrafts: NOOP,
  setPrFileContents: NOOP,
  setProjectRepoNotInOrca: NOOP,
  setSelectedLinearTeamIds: NOOP,
  setSelectedLinearWorkspaceId: NOOP,
  setTaskListSettled: NOOP
}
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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function projectRow(
  id: string,
  number: number,
  itemType: 'ISSUE' | 'PULL_REQUEST' = 'ISSUE'
): GitHubProjectRow {
  return {
    id,
    itemType,
    content: {
      number,
      title: itemType === 'ISSUE' ? 'Board issue #42' : 'Board PR #7',
      body: '',
      url:
        itemType === 'ISSUE'
          ? `https://github.com/acme/app/issues/${number}`
          : `https://github.com/acme/app/pull/${number}`,
      state: 'OPEN',
      isDraft: itemType === 'PULL_REQUEST' ? false : null,
      repository: 'acme/app',
      labels: [],
      assignees: [{ login: 'alice', name: null }]
    },
    updatedAt: '2026-12-20T00:00:00Z'
  }
}

function createProjectEditSyncHarness(options?: {
  initialView?: TasksView
  visibleProviders?: TaskProvider[]
  deferProjectUpdate?: boolean
  deferLinearCreate?: boolean
}) {
  const sent: RecordedCall[] = []
  let connectionGeneration = 1
  let holdGitHubBatch = false
  let pendingGitHubBatch: (() => void)[] = []
  let holdLinearList = false
  let pendingLinearList: (() => void)[] = []
  let pendingProjectUpdate: (() => void) | null = null
  let pendingLinearCreate: (() => void) | null = null

  const githubRecords: GitHubTestRecord[] = [
    {
      id: 'issue:42',
      type: 'issue',
      number: 42,
      title: 'Board issue #42',
      state: 'open',
      url: 'https://github.com/acme/app/issues/42',
      labels: [],
      updatedAt: '2026-12-20T00:00:00Z',
      author: 'alice',
      assignedToMe: true
    },
    {
      id: 'pr:7',
      type: 'pr',
      number: 7,
      title: 'Board PR #7',
      state: 'open',
      url: 'https://github.com/acme/app/pull/7',
      labels: [],
      updatedAt: '2026-12-20T01:00:00Z',
      author: 'alice',
      assignedToMe: false,
      reviewRequested: true
    }
  ]

  const linearIssues = [
    {
      id: 'ws-a:ENG-1',
      identifier: 'ENG-1',
      title: 'Linear task',
      url: 'https://linear.app/ws-a/issue/ENG-1',
      updatedAt: '2026-12-20T00:00:00Z',
      priority: 2,
      labels: [],
      state: { name: 'In Progress', type: 'started', color: '#f2c94c' },
      team: { id: 'team-a', name: 'team-a', key: 'ENG' },
      workspaceId: 'ws-a',
      workspaceName: 'ws-a'
    }
  ]

  const queryGitHub = (query: string) =>
    githubRecords.filter(
      (r) =>
        (!query.includes('is:issue') || r.type === 'issue') &&
        (!query.includes('is:pr') || r.type === 'pr') &&
        (!query.includes('is:open') || r.state === 'open') &&
        (!query.includes('is:closed') || r.state === 'closed') &&
        (!query.includes('assignee:@me') || r.assignedToMe) &&
        (!query.includes('review-requested:@me') || Boolean(r.reviewRequested)) &&
        (!query.includes('author:@me') || r.type === 'pr')
    )

  const client: RpcClient = {
    sendRequest: async (method, params): Promise<RpcResponse> => {
      const record = isRecord(params) ? params : undefined
      sent.push({ method, params: record })
      const ok = (result: unknown): RpcResponse => ({ id: String(sent.length), ok: true, result })
      if (method === 'status.get') {
        return ok({
          runtimeId: 'runtime-1',
          hostDescriptor: { installationId: 'install-1' },
          capabilities: [GITHUB_EXACT_WORK_ITEM_TARGET_RUNTIME_CAPABILITY]
        })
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
        return ok({ results: queries.map((query) => ({ items: queryGitHub(query) })) })
      }
      if (method === 'github.listWorkItems') {
        return ok({ items: queryGitHub(typeof record?.query === 'string' ? record.query : '') })
      }
      if (method === 'github.countWorkItems') {
        return ok(1)
      }
      if (method === 'github.project.updateIssueBySlug') {
        if (options?.deferProjectUpdate) {
          await new Promise<void>((resolve) => {
            pendingProjectUpdate = resolve
          })
        }
        const number = typeof record?.number === 'number' ? record.number : -1
        const updates = isRecord(record?.updates) ? record.updates : {}
        const target = githubRecords.find((item) => item.type === 'issue' && item.number === number)
        if (target) {
          if (updates.state === 'closed' || updates.state === 'open') {
            target.state = updates.state
          }
          if (typeof updates.title === 'string') {
            target.title = updates.title
          }
          if (Array.isArray(updates.removeAssignees) && updates.removeAssignees.includes('alice')) {
            target.assignedToMe = false
          }
        }
        return ok({ ok: true })
      }
      if (method === 'github.mergePR') {
        const prNumber = typeof record?.prNumber === 'number' ? record.prNumber : -1
        const target = githubRecords.find((item) => item.type === 'pr' && item.number === prNumber)
        if (target) {
          target.state = 'merged'
        }
        return ok({ ok: true })
      }
      if (method === 'linear.listIssues') {
        if (holdLinearList) {
          await new Promise<void>((resolve) => {
            pendingLinearList.push(resolve)
          })
        }
        return ok({ items: linearIssues })
      }
      if (method === 'linear.createIssue') {
        if (options?.deferLinearCreate) {
          await new Promise<void>((resolve) => {
            pendingLinearCreate = resolve
          })
        }
        const title = typeof record?.title === 'string' ? record.title : 'Sub-issue'
        const num = linearIssues.length + 1
        const identifier = `ENG-${num}`
        const id = `ws-a:${identifier}`
        linearIssues.push({
          ...linearIssues[0],
          id,
          identifier,
          title,
          url: `https://linear.app/ws-a/issue/${identifier}`
        })
        return ok({ ok: true, id, identifier, title })
      }
      return ok(null)
    },
    subscribe: () => NOOP,
    updateTerminalSubscriptionViewport: NOOP,
    getState: () => 'connected',
    getGeneration: () => connectionGeneration,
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
  const visibleProviders = options?.visibleProviders ?? ['github']
  const loadingTransitions: boolean[] = []
  let latest!: ReturnType<typeof useHarness>
  let setViewState!: (view: TasksView, state?: TaskState, provider?: TaskProvider) => void

  function useHarness() {
    const [tasksView, setTasksView] = useState<TasksView>(options?.initialView ?? 'board')
    const [taskState, setTaskState] = useState<TaskState>('open')
    const [provider, setProvider] = useState<TaskProvider>('github')
    const [items, setItems] = useState<TaskItem[]>([])
    const [error, setError] = useState('')
    const [loading, setLoadingState] = useState(false)
    const [refreshing, setRefreshing] = useState(false)
    const [linearSubIssueTitle, setLinearSubIssueTitle] = useState('')
    const clientRef = useRef<RpcClient | null>(client)
    const loadGenerationRef = useRef(0)
    const defaultLinearTeamSelectionRef = useRef<string[] | null>(null)
    const jiraAccountBindingRef = useRef(null)
    const jiraStatusRequestIdRef = useRef(0)
    const setLoading = useCallback((next: boolean) => {
      loadingTransitions.push(next)
      setLoadingState(next)
    }, [])
    const selection = useMobileTasksSelection(client, () => null, NOOP)
    setViewState = (view, state = 'open', nextProvider: TaskProvider = 'github') => {
      setTasksView(view)
      setTaskState(state)
      setProvider(nextProvider)
    }

    const githubMode: 'items' | 'project' =
      tasksView === 'board' && provider === 'github' ? 'project' : 'items'
    const githubKind = tasksView === 'prs' ? ('prs' as const) : ('issues' as const)
    const appliedQuery =
      tasksView === 'for-you' || tasksView === 'board'
        ? ''
        : `is:${githubKind === 'prs' ? 'pr' : 'issue'} is:${taskState}`

    const baseRoute = {
      ...selection,
      actionItem: selection.actionItem,
      client,
      error,
      setError
    }
    const workspaceAndProject = useMobileTasksWorkspaceAndProjectState(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests wire real workspace/project state with minimal route fields.
      baseRoute as unknown as Parameters<typeof useMobileTasksWorkspaceAndProjectState>[0]
    )

    const baseInput = {
      ...workspaceAndProject,
      ...selection,
      activeGitHubProjectHost: 'github.com',
      appliedQuery,
      beginFileLoad: () => ({ canPublish: () => false, finish: NOOP }),
      client,
      clientRef,
      commentSendNotice: null,
      connState: 'connected' as const,
      defaultLinearTeamSelectionRef,
      detailPayload: null,
      effectiveRepoIds: selectedRepoIds,
      expandedPrFilePath: null,
      findProjectRowRepo: () => GITHUB_REPO,
      githubKind,
      githubMode,
      hiddenSources: [] as const,
      hostCapabilities: null,
      hostId: 'host-1',
      itemReplyDrafts: {},
      items,
      jiraAccountBindingRef,
      jiraConnection: DISCONNECTED_JIRA,
      jiraStatusRequestIdRef,
      keepSettings: NOOP,
      linearCommentDraft: '',
      linearConnected: visibleProviders.includes('linear'),
      linearFilter: 'all' as const,
      linearOrderBy: 'updated' as const,
      linearSubIssueTitle,
      loadGenerationRef,
      loading,
      openWorkspaceCreate: NOOP,
      prFileCommentDrafts: {},
      prFileContents: {},
      provider,
      refreshing,
      repoListEnsureLoaded,
      requestDetailRefresh: NOOP,
      resetGitHubItemsState: NOOP,
      selectedGitLabTodoRepoId: null,
      selectedLinearTeamIds,
      selectedLinearWorkspaceId: 'ws-a',
      selectedRepoIds,
      serverRepoList: repos,
      ...NOOP_SETTERS,
      setError,
      setItems,
      setLinearSubIssueTitle,
      setLoading,
      setRefreshing,
      taskState,
      taskStateHydrated: true,
      taskUiReady: true,
      tasksSupported: true,
      tasksView,
      visibleProviders,
      gitlabMissing: false
    }

    const providerActions = useMobileTasksProviderLoadActions(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests wire real task-stream, list-loading, and project-board stages.
      baseInput as unknown as Parameters<typeof useTaskStreams>[0]
    )
    const taskStreams = useTaskStreams(providerActions)
    const listLoading = useMobileTasksTaskListLoading(taskStreams)
    const { loadTasks } = listLoading
    useEffect(() => {
      void loadTasks()
    }, [loadTasks])
    const withPatchedItems = { ...listLoading, setItems: taskStreams.patchTaskItems }
    const commentActions = useMobileTasksProjectWorkspaceCommentActions(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests supply the slice read by project workspace/comment actions.
      withPatchedItems as unknown as Parameters<
        typeof useMobileTasksProjectWorkspaceCommentActions
      >[0]
    )
    const threadReply = useMobileTasksProjectThreadReplyActions(commentActions)
    const metadataActions = useMobileTasksProjectMetadataActions(threadReply)
    const reviewChecks = useMobileTasksProjectReviewCheckActions(metadataActions)
    const fileMerge = useMobileTasksProjectFileMergeActions(reviewChecks)
    const linearActions = useMobileTasksLinearItemActions(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests supply the slice read by linear item actions.
      fileMerge as unknown as Parameters<typeof useMobileTasksLinearItemActions>[0]
    )
    return { ...fileMerge, ...linearActions, error }
  }

  function Harness() {
    latest = useHarness()
    return null
  }

  let root: ReactTestRenderer | null = null
  const tick = async (times = 2) => {
    for (let i = 0; i < times; i += 1) {
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0))
      })
    }
  }
  const flush = async (): Promise<void> => {
    for (let step = 0; step < 50; step += 1) {
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0))
      })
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
    throw new Error(
      `Timed out waiting to settle (streamsSettled=${String(latest.streamsSettled)}, streamsReading=${String(latest.streamsReading)})`
    )
  }
  const release = async (queue: (() => void)[]) => {
    await act(async () => {
      for (const resolve of queue.splice(0)) {
        resolve()
      }
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
  }
  const linearTask: Extract<TaskItem, { provider: 'linear' }> = {
    key: 'linear:ws-a:ENG-1',
    provider: 'linear',
    title: 'Linear task',
    subtitle: 'ENG-1',
    status: 'In Progress',
    updatedAt: '2026-12-20T00:00:00Z',
    source: linearIssues[0]
  }
  return {
    sent,
    queryClient,
    loadingTransitions,
    linearTask,
    model: () => latest,
    tick,
    flush,
    forYouTitles: () => {
      const sections = forYouSections(latest.streamRows, '')
      return [...sections.review, ...sections.mine, ...sections.assigned].map((item) => item.title)
    },
    setHoldGitHubBatch: (hold: boolean) => {
      holdGitHubBatch = hold
    },
    releaseGitHubBatch: async () => {
      holdGitHubBatch = false
      await release(pendingGitHubBatch)
    },
    setHoldLinearList: (hold: boolean) => {
      holdLinearList = hold
    },
    releaseLinearList: async () => {
      holdLinearList = false
      await release(pendingLinearList)
    },
    resolveDeferredProjectUpdate: async () => {
      const next = pendingProjectUpdate
      pendingProjectUpdate = null
      if (next) {
        await release([next])
      }
    },
    resolveDeferredLinearCreate: async () => {
      const next = pendingLinearCreate
      pendingLinearCreate = null
      if (next) {
        await release([next])
      }
    },
    bumpConnectionGeneration: () => {
      connectionGeneration += 1
    },
    addOpenGitHubIssue: (number: number, title: string) => {
      githubRecords.push({
        id: `issue:${number}`,
        type: 'issue',
        number,
        title,
        state: 'open',
        url: `https://github.com/acme/app/issues/${number}`,
        labels: [],
        updatedAt: '2026-12-20T02:00:00Z',
        author: 'alice',
        assignedToMe: true
      })
    },
    setViewOnly: (view: TasksView, state: TaskState = 'open', nextProvider?: TaskProvider) =>
      act(() => setViewState(view, state, nextProvider)),
    switchView: async (view: TasksView, state: TaskState = 'open', nextProvider?: TaskProvider) => {
      act(() => setViewState(view, state, nextProvider))
      await flush()
    },
    mount: () =>
      act(() => {
        root = create(
          <QueryClientProvider client={queryClient}>
            <Harness />
          </QueryClientProvider>
        )
      }),
    unmount: () => {
      act(() => root?.unmount())
      root = null
    }
  }
}

async function withHarness(
  options: Parameters<typeof createProjectEditSyncHarness>[0],
  run: (harness: ReturnType<typeof createProjectEditSyncHarness>) => Promise<void>
): Promise<void> {
  const harness = createProjectEditSyncHarness(options)
  try {
    harness.mount()
    await harness.flush()
    await run(harness)
  } finally {
    harness.unmount()
    harness.queryClient.clear()
  }
}

describe('GitHub Projects board edit stream sync (STA-32887)', () => {
  it('restarts For you GitHub read instead of staying on Loading tasks when a board close succeeds mid-read', () =>
    withHarness(
      { initialView: 'board', visibleProviders: ['github'], deferProjectUpdate: true },
      async (harness) => {
        const row = projectRow('item-42', 42, 'ISSUE')
        let editPromise!: Promise<void>
        act(() => {
          editPromise = harness.model().mutateProjectRowIssueOrPr(row, { state: 'closed' })
        })
        await harness.tick()

        // Switch to For you (no saved rows, GitHub only) while the board close RPC is still saving.
        harness.setHoldGitHubBatch(true)
        harness.setViewOnly('for-you')
        await harness.tick()
        expect(harness.model().streamsSettled).toBe(false)
        expect(harness.model().streamsReading).toBe(true)
        expect(
          harness.sent.filter((call) => call.method === 'github.listWorkItemsBatch')
        ).toHaveLength(1)

        // Board edit succeeds while the first For you GitHub batch read is in flight.
        harness.setHoldGitHubBatch(false)
        await harness.resolveDeferredProjectUpdate()
        await act(async () => {
          await editPromise
        })
        await harness.releaseGitHubBatch()
        await harness.flush()

        expect(harness.model().streamsSettled).toBe(true)
        expect(harness.model().streamsReading).toBe(false)
        expect(harness.model().streamNotice).toBe('')
        expect(
          harness.sent.filter((call) => call.method === 'github.listWorkItemsBatch').length
        ).toBeGreaterThanOrEqual(2)
        expect(harness.forYouTitles()).not.toContain('Board issue #42')
        expect(harness.forYouTitles()).toContain('Board PR #7')
      }
    ))

  it('re-reads only GitHub streams on For you with saved rows and keeps unaffected Linear at 0 RPCs', () =>
    withHarness(
      { initialView: 'for-you', visibleProviders: ['github', 'linear'], deferProjectUpdate: true },
      async (harness) => {
        expect(harness.forYouTitles()).toEqual(['Board PR #7', 'Board issue #42', 'Linear task'])

        await harness.switchView('board')
        let editPromise!: Promise<void>
        act(() => {
          editPromise = harness
            .model()
            .mutateProjectRowIssueOrPr(projectRow('item-42', 42, 'ISSUE'), { state: 'closed' })
        })
        await harness.tick()

        // Switch back to For you while saving; cached rows are still fresh (< 60s), so no read starts on switch.
        harness.sent.length = 0
        await harness.switchView('for-you')
        expect(harness.sent).toEqual([])
        expect(harness.forYouTitles()).toContain('Board issue #42')

        // Board edit succeeds: GitHub stream refreshes, Linear stays at 0 RPCs, closed item disappears.
        await harness.resolveDeferredProjectUpdate()
        await act(async () => {
          await editPromise
        })
        await harness.flush()

        expect(harness.sent.some((call) => call.method === 'github.listWorkItemsBatch')).toBe(true)
        expect(harness.sent.some((call) => call.method === 'linear.listIssues')).toBe(false)
        expect(harness.forYouTitles()).not.toContain('Board issue #42')
        expect(harness.forYouTitles()).toContain('Linear task')
      }
    ))

  it('fires 0 stream/list RPCs while staying on Projects board, then re-reads only GitHub on switch', () =>
    withHarness(
      { initialView: 'for-you', visibleProviders: ['github', 'linear'] },
      async (harness) => {
        await harness.switchView('board')
        harness.sent.length = 0
        harness.loadingTransitions.length = 0

        await act(async () => {
          await harness
            .model()
            .mutateProjectRowIssueOrPr(projectRow('item-42', 42, 'ISSUE'), { state: 'closed' })
        })
        await act(async () => {
          await harness
            .model()
            .mutateProjectRowMetadata(projectRow('item-42', 42, 'ISSUE'), { addLabels: ['bug'] })
        })
        await act(async () => {
          await harness
            .model()
            .mergeProjectGitHubPullRequest(projectRow('item-7', 7, 'PULL_REQUEST'), 'squash')
        })
        await harness.tick()

        expect(harness.sent.map((call) => call.method)).toEqual([
          'github.project.updateIssueBySlug',
          'github.project.updateIssueBySlug',
          'github.mergePR'
        ])
        expect(harness.loadingTransitions).not.toContain(true)

        // Switching back to For you within 60s re-reads GitHub fresh and skips Linear (0 RPCs).
        harness.sent.length = 0
        await harness.switchView('for-you')
        expect(harness.sent.some((call) => call.method === 'github.listWorkItemsBatch')).toBe(true)
        expect(harness.sent.some((call) => call.method === 'linear.listIssues')).toBe(false)
        expect(harness.forYouTitles()).toEqual(['Linear task'])
      }
    ))

  it('refreshes Issues when switching from Projects board to Issues before the board edit settles', () =>
    withHarness(
      { initialView: 'board', visibleProviders: ['github', 'linear'], deferProjectUpdate: true },
      async (harness) => {
        let editPromise!: Promise<void>
        act(() => {
          editPromise = harness
            .model()
            .mutateProjectRowIssueOrPr(projectRow('item-42', 42, 'ISSUE'), { state: 'closed' })
        })
        await harness.tick()

        await harness.switchView('issues')
        expect(harness.model().items.map((item) => item.title)).toContain('Board issue #42')
        harness.sent.length = 0

        await harness.resolveDeferredProjectUpdate()
        await act(async () => {
          await editPromise
        })
        await harness.flush()

        expect(harness.sent.some((call) => call.method === 'github.listWorkItems')).toBe(true)
        expect(harness.sent.some((call) => call.method === 'linear.listIssues')).toBe(false)
        expect(harness.model().items.map((item) => item.title)).not.toContain('Board issue #42')
      }
    ))

  it('does not cancel or re-trigger reads on a reconnected client when a pre-reconnect board edit settles', () =>
    withHarness(
      { initialView: 'board', visibleProviders: ['github'], deferProjectUpdate: true },
      async (harness) => {
        let editPromise!: Promise<void>
        act(() => {
          editPromise = harness
            .model()
            .mutateProjectRowIssueOrPr(projectRow('item-42', 42, 'ISSUE'), { state: 'closed' })
        })
        await harness.tick()

        // Simulate reconnect before switching to For you, with a new batch read in flight on the new connection.
        harness.bumpConnectionGeneration()
        harness.addOpenGitHubIssue(100, 'Post-reconnect issue')
        harness.setHoldGitHubBatch(true)
        harness.setViewOnly('for-you')
        await harness.tick()
        expect(
          harness.sent.filter((call) => call.method === 'github.listWorkItemsBatch')
        ).toHaveLength(1)

        await harness.resolveDeferredProjectUpdate()
        await act(async () => {
          await editPromise
        })
        await harness.releaseGitHubBatch()
        await harness.flush()

        expect(
          harness.sent.filter((call) => call.method === 'github.listWorkItemsBatch')
        ).toHaveLength(1)
        expect(harness.model().streamsSettled).toBe(true)
        expect(harness.forYouTitles()).toContain('Post-reconnect issue')
      }
    ))

  it('recovers cleanly on direct invalidateTaskStreams and fires 0 stream RPCs after unmount', () =>
    withHarness({ initialView: 'board', visibleProviders: ['github'] }, async (harness) => {
      harness.setHoldGitHubBatch(true)
      harness.setViewOnly('for-you')
      await harness.tick()
      expect(harness.model().streamsSettled).toBe(false)

      harness.setHoldGitHubBatch(false)
      act(() => {
        harness.model().invalidateTaskStreams({ provider: 'github' })
      })
      await harness.releaseGitHubBatch()
      await harness.flush()

      expect(harness.model().streamsSettled).toBe(true)
      expect(harness.model().streamsReading).toBe(false)
      expect(harness.forYouTitles()).toContain('Board issue #42')

      // After unmount, late invalidation or refresh must not fire new stream RPCs.
      const capturedInvalidate = harness.model().invalidateTaskStreams
      const capturedRefresh = harness.model().refreshTaskStreams
      harness.setHoldGitHubBatch(true)
      act(() => {
        void capturedRefresh({})
      })
      await harness.tick()
      const batchesBeforeUnmount = harness.sent.filter(
        (call) => call.method === 'github.listWorkItemsBatch'
      ).length
      harness.unmount()
      harness.setHoldGitHubBatch(false)
      act(() => {
        capturedInvalidate({ provider: 'github' })
        void capturedRefresh({ join: true })
      })
      await harness.releaseGitHubBatch()
      await harness.tick()
      expect(
        harness.sent.filter((call) => call.method === 'github.listWorkItemsBatch')
      ).toHaveLength(batchesBeforeUnmount)
    }))

  it('refreshes Linear stream and switched Linear board when createLinearSubIssue succeeds mid-read', () =>
    withHarness(
      { initialView: 'board', visibleProviders: ['github', 'linear'], deferLinearCreate: true },
      async (harness) => {
        act(() => {
          harness.model().setLinearSubIssueTitle('New sub-issue')
        })
        let createPromise!: Promise<void>
        act(() => {
          createPromise = harness.model().createLinearSubIssue(harness.linearTask)
        })
        await harness.tick()

        harness.setHoldLinearList(true)
        harness.setViewOnly('for-you')
        await harness.tick()
        expect(harness.model().streamsSettled).toBe(false)
        const githubBatchesBefore = harness.sent.filter(
          (call) => call.method === 'github.listWorkItemsBatch'
        ).length

        harness.setHoldLinearList(false)
        await harness.resolveDeferredLinearCreate()
        await act(async () => {
          await createPromise
        })
        await harness.releaseLinearList()
        await harness.flush()

        expect(harness.model().streamsSettled).toBe(true)
        expect(harness.model().streamsReading).toBe(false)
        expect(
          harness.sent.filter((call) => call.method === 'github.listWorkItemsBatch').length
        ).toBe(githubBatchesBefore)
        expect(harness.forYouTitles()).toContain('New sub-issue')

        // Switching from For you onto the Linear board mid-create reloads the Linear board with 0 GitHub RPCs.
        act(() => {
          harness.model().setLinearSubIssueTitle('Board sub-issue')
        })
        act(() => {
          createPromise = harness.model().createLinearSubIssue(harness.linearTask)
        })
        await harness.tick()
        await harness.switchView('board', 'open', 'linear')
        harness.sent.length = 0
        await harness.resolveDeferredLinearCreate()
        await act(async () => {
          await createPromise
        })
        await harness.flush()
        expect(harness.sent.some((call) => call.method === 'linear.listIssues')).toBe(true)
        expect(harness.sent.some((call) => call.method.startsWith('github.'))).toBe(false)
        expect(harness.model().items.map((item) => item.title)).toContain('Board sub-issue')
      }
    ))
})
