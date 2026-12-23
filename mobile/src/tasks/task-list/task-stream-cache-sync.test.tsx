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
import { forYouSections } from './task-entries'
import type { TasksTab, TaskState } from './task-view'
import { taskListKey } from '../screen-state/task-query-storage'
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
const DISCONNECTED_JIRA = { connected: false, sites: [], selection: null, credentialError: null }
const GITHUB_REPO: RepoSummary = {
  id: 'repo-1',
  displayName: 'app',
  path: '/work/app',
  kind: 'git'
}
const INITIAL_LINEAR_ISSUE = {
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

function createCrossTabSyncHarness(options?: {
  deferGitHubUpdate?: boolean
  includeGitLab?: boolean
}) {
  const sent: RecordedCall[] = []
  let connectionGeneration = 1
  let holdGitHubBatch = false
  let pendingGitHubBatch: (() => void)[] = []
  const githubRecords: GitHubTestRecord[] = [
    {
      id: 'issue:42',
      type: 'issue',
      number: 42,
      title: 'Fix mobile sync',
      state: 'open',
      url: 'https://github.com/acme/app/issues/42',
      labels: [],
      updatedAt: '2026-12-20T00:00:00Z',
      author: 'alice',
      assignedToMe: true
    },
    {
      id: 'issue:99',
      type: 'issue',
      number: 99,
      title: 'Previously closed issue',
      state: 'closed',
      url: 'https://github.com/acme/app/issues/99',
      labels: [],
      updatedAt: '2026-12-19T00:00:00Z',
      author: 'alice',
      assignedToMe: true
    },
    {
      id: 'pr:7',
      type: 'pr',
      number: 7,
      title: 'Ship task sync',
      state: 'open',
      url: 'https://github.com/acme/app/pull/7',
      labels: [],
      updatedAt: '2026-12-20T01:00:00Z',
      author: 'alice',
      assignedToMe: false,
      reviewRequested: true
    }
  ]
  let linearIssue = { ...INITIAL_LINEAR_ISSUE }
  let gitlabIssueState: 'opened' | 'closed' = 'opened'
  let pendingGitHubUpdate: (() => void) | null = null

  const queryGitHub = (query: string) =>
    githubRecords.filter((record) => {
      if (query.includes('is:issue') && record.type !== 'issue') {
        return false
      }
      if (query.includes('is:pr') && record.type !== 'pr') {
        return false
      }
      if (query.includes('is:open') && record.state !== 'open') {
        return false
      }
      if (query.includes('is:closed') && record.state !== 'closed') {
        return false
      }
      if (query.includes('assignee:@me') && !record.assignedToMe) {
        return false
      }
      if (query.includes('review-requested:@me') && !record.reviewRequested) {
        return false
      }
      if (query.includes('author:@me') && record.type !== 'pr') {
        return false
      }
      return true
    })

  const client: RpcClient = {
    sendRequest: async (method, params): Promise<RpcResponse> => {
      const record = isRecord(params) ? params : undefined
      sent.push({ method, params: record })
      if (method === 'status.get') {
        return {
          id: String(sent.length),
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
          id: String(sent.length),
          ok: true,
          result: { results: queries.map((query) => ({ items: queryGitHub(query) })) }
        }
      }
      if (method === 'github.listWorkItems') {
        const query = typeof record?.query === 'string' ? record.query : ''
        return { id: String(sent.length), ok: true, result: { items: queryGitHub(query) } }
      }
      if (method === 'github.countWorkItems') {
        return { id: String(sent.length), ok: true, result: 1 }
      }
      if (method === 'github.updateIssue') {
        if (options?.deferGitHubUpdate) {
          await new Promise<void>((resolve) => {
            pendingGitHubUpdate = resolve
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
        return { id: String(sent.length), ok: true, result: { ok: true } }
      }
      if (method === 'github.mergePR') {
        const prNumber = typeof record?.prNumber === 'number' ? record.prNumber : -1
        const target = githubRecords.find((item) => item.type === 'pr' && item.number === prNumber)
        if (target) {
          target.state = 'merged'
        }
        return { id: String(sent.length), ok: true, result: { ok: true } }
      }
      if (method === 'linear.listIssues') {
        const filter = record?.filter
        const isClosed = linearIssue.state.type === 'completed'
        const items =
          filter === 'assigned'
            ? isClosed
              ? []
              : [linearIssue]
            : filter === 'completed'
              ? isClosed
                ? [linearIssue]
                : []
              : [linearIssue]
        return { id: String(sent.length), ok: true, result: { items } }
      }
      if (method === 'linear.updateIssue') {
        const updates = isRecord(record?.updates) ? record.updates : {}
        if (updates.stateId === 'state-done') {
          linearIssue = {
            ...linearIssue,
            state: { name: 'Done', type: 'completed', color: '#3fb950' }
          }
        }
        return { id: String(sent.length), ok: true, result: { ok: true } }
      }
      if (method === 'gitlab.listWorkItems') {
        const state = record?.state
        const matches = state === gitlabIssueState
        return {
          id: String(sent.length),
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
          id: String(sent.length),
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
        return { id: String(sent.length), ok: true, result: { ok: true } }
      }
      return { id: String(sent.length), ok: true, result: null }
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
  let latest!: ReturnType<typeof useCrossTabHarness>
  let setTabState!: (tab: TasksTab, state?: TaskState) => void

  function useCrossTabHarness() {
    const [tasksView, setTasksView] = useState<TasksTab>('for-you')
    const [taskState, setTaskState] = useState<TaskState>('open')
    const [items, setItems] = useState<TaskItem[]>([])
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
    setTabState = (tab, state = 'open') => {
      setTasksView(tab)
      setTaskState(state)
    }

    const githubKind = tasksView === 'prs' ? ('prs' as const) : ('issues' as const)
    const appliedQuery =
      tasksView === 'for-you' ? '' : `is:${githubKind === 'prs' ? 'pr' : 'issue'} is:${taskState}`

    const baseInput = {
      ...mutation,
      ...selection,
      activeGitHubProjectHost: 'github.com',
      appliedQuery,
      beginFileLoad: () => ({ canPublish: () => false, finish: NOOP }),
      client,
      clientRef,
      connState: 'connected' as const,
      defaultLinearTeamSelectionRef,
      detailPayload: null,
      effectiveRepoIds: selectedRepoIds,
      expandedPrFilePath: null,
      findProjectRowRepo: () => GITHUB_REPO,
      githubKind,
      githubMode: 'items' as const,
      hiddenSources: [] as const,
      hostCapabilities: null,
      hostId: 'host-1',
      isProjectRowOpen: () => false,
      itemReplyDrafts: {},
      items,
      jiraAccountBindingRef,
      jiraConnection: DISCONNECTED_JIRA,
      jiraStatusRequestIdRef,
      keepSettings: NOOP,
      linearConnected: true,
      linearFilter: 'all' as const,
      linearOrderBy: 'updated' as const,
      loadGenerationRef,
      loading,
      patchOpenProjectRowDetail: NOOP,
      prFileCommentDrafts: {},
      prFileContents: {},
      projectMutating: false,
      projectRowDetail: null,
      provider: 'github' as const,
      refreshing,
      repoListEnsureLoaded,
      reportProjectRowError: NOOP,
      requestDetailRefresh: NOOP,
      resetGitHubItemsState: NOOP,
      selectedGitLabTodoRepoId: null,
      selectedLinearTeamIds,
      selectedLinearWorkspaceId: 'ws-a',
      selectedRepoIds,
      serverRepoList: repos,
      setDetailPayload: NOOP,
      setError,
      setExpandedPrFilePath: NOOP,
      setGithubCountedTotalPages: NOOP,
      setGithubPages: NOOP,
      setGithubProjectTable: NOOP,
      setGithubRepoSources: NOOP,
      setGithubSourceErrors: NOOP,
      setGithubSourceFallbacks: NOOP,
      setItemAddAssigneesDraft: NOOP,
      setItemAddLabelsDraft: NOOP,
      setItemRemoveAssigneesDraft: NOOP,
      setItemRemoveLabelsDraft: NOOP,
      setItemReplyDrafts: NOOP,
      setItems,
      setJiraConnection: NOOP,
      setLinearConnected: NOOP,
      setLinearTeams: NOOP,
      setLinearWorkspaces: NOOP,
      setLoading,
      setPrFileCommentDrafts: NOOP,
      setPrFileContents: NOOP,
      setProjectMutating: NOOP,
      setProjectRowDetailError: NOOP,
      setProjectRowItem: NOOP,
      setRefreshing,
      setSelectedLinearTeamIds: NOOP,
      setSelectedLinearWorkspaceId: NOOP,
      setTaskListSettled: NOOP,
      taskState,
      taskStateHydrated: true,
      taskUiReady: true,
      tasksSupported: true,
      tasksView,
      visibleProviders: options?.includeGitLab
        ? (['github', 'linear', 'gitlab'] as const)
        : (['github', 'linear'] as const),
      gitlabMissing: false
    }

    const providerActions = useMobileTasksProviderLoadActions(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests wire the real task-stream, list-loading, and item-mutation stages with a minimal screen-state stub.
      baseInput as unknown as Parameters<typeof useTaskStreams>[0]
    )
    const taskStreams = useTaskStreams(providerActions)
    const listLoading = useMobileTasksTaskListLoading(taskStreams)
    const patchedModel = { ...listLoading, setItems: taskStreams.patchTaskItems }
    const fileMerge = useMobileTasksProjectFileMergeActions(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests supply the slice read by the mutation action hooks.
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
      error
    }
  }

  function Harness() {
    latest = useCrossTabHarness()
    return null
  }

  let root: ReactTestRenderer | null = null
  const flushRealStreams = async (): Promise<void> => {
    for (let step = 0; step < 50; step += 1) {
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0))
      })
      if (latest.taskStateHydrated && latest.streamsSettled && !latest.streamsReading) {
        return
      }
    }
    throw new Error('Timed out waiting for task streams to settle')
  }
  return {
    sent,
    queryClient,
    model: () => latest,
    flush: flushRealStreams,
    forYouTitles: () => {
      const sections = forYouSections(latest.streamRows, '')
      return [...sections.review, ...sections.mine, ...sections.assigned].map((item) => item.title)
    },
    setHoldGitHubBatch: (hold: boolean) => {
      holdGitHubBatch = hold
    },
    releaseGitHubBatch: async () => {
      holdGitHubBatch = false
      await act(async () => {
        const waiting = pendingGitHubBatch.splice(0)
        for (const resolve of waiting) {
          resolve()
        }
        await new Promise((resolve) => setTimeout(resolve, 0))
      })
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
    setTabOnly: (tab: TasksTab, state: TaskState = 'open') => {
      act(() => {
        setTabState(tab, state)
      })
    },
    resolveDeferredGitHubUpdate: async () => {
      await act(async () => {
        pendingGitHubUpdate?.()
        pendingGitHubUpdate = null
        await new Promise((resolve) => setTimeout(resolve, 0))
      })
    },
    switchTab: async (tab: TasksTab, state: TaskState = 'open') => {
      act(() => {
        setTabState(tab, state)
      })
      await flushRealStreams()
      if (tab !== 'for-you') {
        await act(async () => {
          await latest.loadTasks()
        })
      }
      await flushRealStreams()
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

describe('useTaskStreams cross-tab mutation sync (STA-32764)', () => {
  it('removes a closed GitHub issue from For you and re-reads only GitHub streams when returning within 60s', async () => {
    const harness = createCrossTabSyncHarness()
    try {
      harness.mount()
      await harness.flush()
      expect(harness.forYouTitles()).toContain('Fix mobile sync')

      // Populate an unrelated cached tasks.list snapshot (Issues closed) to verify closing #42 does not bump its dataUpdatedAt.
      await harness.switchTab('issues', 'closed')
      const closedListKey = taskListKey('host-1', {
        provider: 'github',
        kind: 'issues',
        query: 'is:issue is:closed',
        repos: GITHUB_REPO.id
      })
      const closedListUpdatedAtBefore =
        harness.queryClient.getQueryState(closedListKey)?.dataUpdatedAt ?? 0
      expect(closedListUpdatedAtBefore).toBeGreaterThan(0)

      // Switch to Issues (open) and close #42 via the real toggleGitHubStatus action.
      await harness.switchTab('issues', 'open')
      const openIssue = harness
        .model()
        .items.find((item) => item.provider === 'github' && item.source.number === 42)
      expect(openIssue?.provider).toBe('github')
      if (openIssue?.provider !== 'github') {
        throw new Error('Expected GitHub issue #42 on Issues')
      }
      harness.sent.length = 0
      act(() => {
        harness.model().setActionItem(openIssue)
      })
      await act(async () => {
        await harness.model().toggleGitHubStatus(openIssue)
      })
      expect(harness.model().error).toBe('')
      expect(harness.sent.some((call) => call.method === 'github.updateIssue')).toBe(true)
      // Same-tab GitHub mutation must not waste RPCs re-reading the fresh Linear stream.
      expect(harness.sent.some((call) => call.method === 'linear.listIssues')).toBe(false)
      await harness.flush()
      expect(harness.queryClient.getQueryState(closedListKey)?.dataUpdatedAt).toBe(
        closedListUpdatedAtBefore
      )

      // Return to For you with the GitHub refetch held: closed issue must already be gone before the refetch resolves (zero flash).
      harness.sent.length = 0
      harness.setHoldGitHubBatch(true)
      harness.setTabOnly('for-you')
      expect(harness.forYouTitles()).not.toContain('Fix mobile sync')

      await harness.releaseGitHubBatch()
      await harness.flush()
      expect(harness.forYouTitles()).not.toContain('Fix mobile sync')
      expect(harness.sent.some((call) => call.method.startsWith('github.'))).toBe(true)
      expect(harness.sent.some((call) => call.method === 'linear.listIssues')).toBe(false)

      // Revisiting For you again within 60s with no further mutation stays at 0 RPCs.
      await harness.switchTab('issues', 'open')
      harness.sent.length = 0
      await harness.switchTab('for-you')
      expect(harness.sent).toEqual([])
    } finally {
      harness.unmount()
      harness.queryClient.clear()
    }
  })

  it('syncs merged PRs, reopened issues, metadata edits, and Linear status changes back to For you within 60s', async () => {
    const harness = createCrossTabSyncHarness()
    try {
      harness.mount()
      await harness.flush()
      expect(harness.forYouTitles()).toEqual([
        'Ship task sync',
        'Fix mobile sync',
        'Workspace A task'
      ])

      // 1. Merge PR #7 on Pull requests -> gone from For you within 60s.
      await harness.switchTab('prs', 'open')
      const openPr = harness
        .model()
        .items.find((item) => item.provider === 'github' && item.source.number === 7)
      if (openPr?.provider !== 'github') {
        throw new Error('Expected GitHub PR #7 on Pull requests')
      }
      await act(async () => {
        await harness.model().mergeHostedReview(openPr, 'squash')
      })
      expect(harness.model().error).toBe('')
      await harness.flush()
      await harness.switchTab('for-you')
      expect(harness.forYouTitles()).not.toContain('Ship task sync')

      // 2. Reopen closed issue #99 on Issues (closed) -> appears on For you within 60s.
      await harness.switchTab('issues', 'closed')
      const closedIssue = harness
        .model()
        .items.find((item) => item.provider === 'github' && item.source.number === 99)
      if (closedIssue?.provider !== 'github') {
        throw new Error('Expected closed GitHub issue #99 on Issues (closed)')
      }
      act(() => {
        harness.model().setActionItem(closedIssue)
      })
      await act(async () => {
        await harness.model().toggleGitHubStatus(closedIssue)
      })
      expect(harness.model().error).toBe('')
      await harness.flush()
      await harness.switchTab('for-you')
      expect(harness.forYouTitles()).toContain('Previously closed issue')

      // 3. Unassign #42 via updateGitHubIssueMetadata (which calls refreshList() then setItems(...)) -> invalidation survives patchTaskItems.
      await harness.switchTab('issues', 'open')
      const issue42 = harness
        .model()
        .items.find((item) => item.provider === 'github' && item.source.number === 42)
      if (issue42?.provider !== 'github') {
        throw new Error('Expected GitHub issue #42 on Issues')
      }
      act(() => {
        harness.model().setActionItem(issue42)
      })
      await act(async () => {
        await harness.model().updateGitHubIssueMetadata(issue42, {
          title: 'Fix mobile sync (unassigned)',
          removeAssignees: ['alice']
        })
      })
      expect(harness.model().error).toBe('')
      await harness.flush()
      harness.sent.length = 0
      await harness.switchTab('for-you')
      expect(harness.sent.some((call) => call.method.startsWith('github.'))).toBe(true)
      expect(harness.forYouTitles()).not.toContain('Fix mobile sync')
      expect(harness.forYouTitles()).not.toContain('Fix mobile sync (unassigned)')

      // 4. Mark Linear issue Done on Issues -> disappears from For you within 60s.
      await harness.switchTab('issues', 'open')
      const linearTask = harness
        .model()
        .streamRows.flatMap((row) => row.items)
        .find((item) => item.provider === 'linear')
      if (linearTask?.provider !== 'linear') {
        throw new Error('Expected Linear issue on Issues')
      }
      await act(async () => {
        await harness.model().setLinearStatus(linearTask, {
          id: 'state-done',
          name: 'Done',
          type: 'completed',
          color: '#3fb950'
        })
      })
      expect(harness.model().error).toBe('')
      await harness.flush()
      await harness.switchTab('for-you')
      expect(harness.forYouTitles()).not.toContain('Workspace A task')
    } finally {
      harness.unmount()
      harness.queryClient.clear()
    }
  })

  it('removes a closed GitHub issue from For you even when switching back before the close RPC settles', async () => {
    const harness = createCrossTabSyncHarness({ deferGitHubUpdate: true })
    try {
      harness.mount()
      await harness.flush()
      expect(harness.forYouTitles()).toContain('Fix mobile sync')

      await harness.switchTab('issues', 'open')
      const openIssue = harness
        .model()
        .items.find((item) => item.provider === 'github' && item.source.number === 42)
      if (openIssue?.provider !== 'github') {
        throw new Error('Expected GitHub issue #42 on Issues')
      }
      act(() => {
        harness.model().setActionItem(openIssue)
      })
      let closePromise!: Promise<void>
      act(() => {
        closePromise = harness.model().toggleGitHubStatus(openIssue)
      })
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0))
      })

      // Leave Issues and return to For you while github.updateIssue is still in flight.
      await harness.switchTab('for-you')
      expect(harness.forYouTitles()).toContain('Fix mobile sync')

      // Once the close RPC resolves, For you drops the closed issue and re-reads GitHub streams.
      await harness.resolveDeferredGitHubUpdate()
      await act(async () => {
        await closePromise
      })
      expect(harness.model().error).toBe('')
      await harness.flush()
      expect(harness.forYouTitles()).not.toContain('Fix mobile sync')
    } finally {
      harness.unmount()
      harness.queryClient.clear()
    }
  })

  it('drops matching GitLab to-dos from For you when closing a GitLab issue and does not cancel a reconnected stream read', async () => {
    const harness = createCrossTabSyncHarness({ includeGitLab: true, deferGitHubUpdate: true })
    try {
      harness.mount()
      await harness.flush()
      expect(harness.forYouTitles()).toContain('GitLab cross-tab issue')

      // Close GitLab issue #11 on Issues -> matching GitLab to-do is dropped from For you within 60s.
      await harness.switchTab('issues', 'open')
      const gitlabIssue = harness
        .model()
        .streamRows.flatMap((row) => row.items)
        .find((item) => item.provider === 'gitlab' && item.source.number === 11)
      if (gitlabIssue?.provider !== 'gitlab') {
        throw new Error('Expected GitLab issue #11 on Issues')
      }
      await act(async () => {
        await harness.model().toggleGitLabStatus(gitlabIssue)
      })
      expect(harness.model().error).toBe('')
      await harness.flush()
      harness.sent.length = 0
      await harness.switchTab('for-you')
      expect(harness.forYouTitles()).not.toContain('GitLab cross-tab issue')
      expect(harness.sent.some((call) => call.method === 'gitlab.todos')).toBe(true)

      // Start closing GitHub #42, then simulate a reconnect while a new For you GitHub fetch is in flight:
      // the late pre-reconnect mutation must not cancel or stall the new connection's stream read.
      await harness.switchTab('issues', 'open')
      const openIssue = harness
        .model()
        .items.find((item) => item.provider === 'github' && item.source.number === 42)
      if (openIssue?.provider !== 'github') {
        throw new Error('Expected GitHub issue #42 on Issues')
      }
      act(() => {
        harness.model().setActionItem(openIssue)
      })
      let closePromise!: Promise<void>
      act(() => {
        closePromise = harness.model().toggleGitHubStatus(openIssue)
      })
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0))
      })

      harness.bumpConnectionGeneration()
      harness.addOpenGitHubIssue(100, 'Post-reconnect issue')
      harness.setHoldGitHubBatch(true)
      harness.setTabOnly('for-you')
      let refreshPromise!: Promise<void>
      act(() => {
        refreshPromise = harness.model().refreshTaskStreams({})
      })
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0))
      })

      await harness.resolveDeferredGitHubUpdate()
      await act(async () => {
        await closePromise
      })
      await harness.releaseGitHubBatch()
      await act(async () => {
        await refreshPromise
      })
      await harness.flush()
      expect(harness.model().streamNotice).toBe('')
      expect(harness.forYouTitles()).toContain('Post-reconnect issue')
      expect(harness.forYouTitles()).not.toContain('Fix mobile sync')
    } finally {
      harness.unmount()
      harness.queryClient.clear()
    }
  })
})
