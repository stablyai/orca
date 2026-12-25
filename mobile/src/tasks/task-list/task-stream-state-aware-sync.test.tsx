import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { useMemo, useRef, useState } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { describe, expect, it, vi } from 'vitest'
import type * as HostQueryPersistence from '../../query/host-query-persistence'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { useMobileTasksSelection } from '../item-detail/github-task-identity'
import { useMobileTasksGithubReplyMergeActions } from '../item-detail/use-mobile-tasks-github-reply-merge-actions'
import { useMobileTasksGitlabGithubStatusActions } from '../item-detail/use-mobile-tasks-gitlab-github-status-actions'
import type { GitHubRepoSources, RepoSummary } from '../mobile-tasks-provider-detail-types'
import type { TaskItem } from '../mobile-tasks-project-workspace-types'
import { useMobileTasksProjectFileMergeActions } from '../project-board/use-mobile-tasks-project-file-merge-actions'
import { useMobileTasksMutation } from '../project-board/use-mobile-tasks-workspace-and-project-state'
import { reconcileRepoSelection } from '../repositories/hosted-repo-selection'
import { taskListKey } from '../screen-state/task-query-storage'
import { forYouSections } from './task-entries'
import {
  createStateAwareSyncRpc,
  GITHUB_REPO,
  makeGitHubRecord,
  NOOP,
  type StateAwareSyncHarnessOptions
} from './task-stream-state-aware-sync.test-fixture'
import type { TasksTab, TaskState } from './task-view'
import { useMobileTasksProviderLoadActions } from './use-mobile-tasks-provider-load-actions'
import { useMobileTasksTaskListLoading } from './use-mobile-tasks-task-list-loading'
import { useTaskStreams } from './use-task-streams'

const DISCONNECTED_JIRA = { connected: false, sites: [], selection: null, credentialError: null }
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

vi.mock('react-native', () => ({}))
vi.mock('../../platform/haptics/haptics', () => ({
  triggerError: () => {},
  triggerSuccess: () => {}
}))
vi.mock('../../query/host-query-persistence', async (importOriginal) => ({
  ...(await importOriginal<typeof HostQueryPersistence>()),
  restoreStoredHostQueries: async () => {}
}))

const tick = async () => {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
}

function createStateAwareSyncHarness(options?: StateAwareSyncHarnessOptions) {
  const rpc = createStateAwareSyncRpc(options)
  const { client, repos, sent } = rpc

  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const initialSelectedRepoIds = options?.initialSelectedRepoIds ?? [GITHUB_REPO.id]
  const selectedLinearTeamIds = new Set<string>()
  const repoListEnsureLoaded = async () => repos
  let latest!: ReturnType<typeof useHarness>
  let setTabState!: (tab: TasksTab, state?: TaskState, customQuery?: string | null) => void
  let setRepoSelectionState!: (repoIds: string[]) => void

  function useHarness() {
    const [tasksView, setTasksView] = useState<TasksTab>('for-you')
    const [taskState, setTaskState] = useState<TaskState>('open')
    const [customQuery, setCustomQuery] = useState<string | null>(null)
    const [selectedRepoIds, setSelectedRepoIds] = useState<Set<string>>(
      () => new Set(initialSelectedRepoIds)
    )
    const [githubRepoSources, setGithubRepoSources] = useState<Record<string, GitHubRepoSources>>(
      {}
    )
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
    setRepoSelectionState = (repoIds) => {
      setSelectedRepoIds(new Set(repoIds))
    }

    const effectiveRepoKey = [...reconcileRepoSelection(repos, [...selectedRepoIds])]
      .sort()
      .join('\n')
    const effectiveRepoIds = useMemo(
      () => new Set(effectiveRepoKey ? effectiveRepoKey.split('\n') : []),
      [effectiveRepoKey]
    )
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
      effectiveRepoIds,
      githubKind,
      githubPages,
      githubRepoSources,
      items,
      jiraAccountBindingRef,
      jiraStatusRequestIdRef,
      loadGenerationRef,
      loading,
      refreshing,
      repoListEnsureLoaded,
      repos,
      resetGitHubItemsState: () => setGithubPages([]),
      selectedLinearTeamIds,
      selectedRepoIds,
      serverRepoList: repos,
      setError,
      setGithubPages,
      setGithubRepoSources,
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
    cachedListItems: (kind: 'issues' | 'prs', query: string, repoKey: string = GITHUB_REPO.id) =>
      queryClient.getQueryData<{ items: TaskItem[] }>(
        taskListKey('host-1', { provider: 'github', kind, query, repos: repoKey })
      )?.items,
    switchRepos: async (repoIds: string[], tab?: TasksTab, state?: TaskState) => {
      act(() => {
        setRepoSelectionState(repoIds)
        if (tab) {
          setTabState(tab, state ?? 'open', null)
        }
      })
      await flush()
      if ((tab ?? latest.tasksView) !== 'for-you') {
        await act(async () => {
          await latest.loadTasks()
        })
      }
      await flush()
    },
    setHoldGitHubBatch: rpc.setHoldGitHubBatch,
    releaseGitHubBatch: () =>
      releaseAll(rpc.pendingGitHubBatch, () => rpc.setHoldGitHubBatch(false)),
    setHoldGitHubList: rpc.setHoldGitHubList,
    releaseGitHubList: () => releaseAll(rpc.pendingGitHubList, () => rpc.setHoldGitHubList(false)),
    setTabOnly: (tab: TasksTab, state: TaskState = 'open', queryOverride: string | null = null) => {
      act(() => setTabState(tab, state, queryOverride))
    },
    resolveGitHubUpdate: () => resolveDeferred(rpc.takeGitHubUpdate),
    resolveGitHubMerge: () => resolveDeferred(rpc.takeGitHubMerge),
    resolveGitLabUpdate: () => resolveDeferred(rpc.takeGitLabUpdate),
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

describe('cross-project late mutation sync (STA-32937)', () => {
  const REPO_A: RepoSummary = {
    id: 'repo-a',
    displayName: 'project-a',
    path: '/work/project-a',
    kind: 'git',
    upstream: { owner: 'acme', repo: 'project-a' }
  }
  const REPO_B: RepoSummary = {
    id: 'repo-b',
    displayName: 'project-b',
    path: '/work/project-b',
    kind: 'git',
    upstream: { owner: 'acme', repo: 'project-b' }
  }

  it('skips reloading another project and preserves loaded pages when a slow save finishes', async () => {
    const harness = createStateAwareSyncHarness({
      deferGitHubUpdate: 'after-commit',
      repos: [REPO_A, REPO_B],
      initialSelectedRepoIds: [REPO_A.id],
      pageSize: 1,
      recordsByRepoId: {
        [REPO_A.id]: [
          makeGitHubRecord(42, 'open', {
            title: 'Project A issue',
            url: 'https://github.com/acme/project-a/issues/42'
          })
        ],
        [REPO_B.id]: [
          makeGitHubRecord(101, 'open', {
            title: 'Project B page 1',
            url: 'https://github.com/acme/project-b/issues/101',
            updatedAt: '2026-12-20T02:00:00Z'
          }),
          makeGitHubRecord(102, 'open', {
            title: 'Project B page 2',
            url: 'https://github.com/acme/project-b/issues/102',
            updatedAt: '2026-12-20T01:00:00Z'
          }),
          makeGitHubRecord(201, 'closed', {
            title: 'Project B closed issue',
            url: 'https://github.com/acme/project-b/issues/201',
            updatedAt: '2026-12-19T00:00:00Z'
          })
        ]
      }
    })
    try {
      harness.mount()
      await harness.flush()

      await harness.switchTab('issues', 'open')
      const projectAIssue = requireGitHubItem(harness.model().items, 42)
      act(() => harness.model().setActionItem(projectAIssue))
      const closePromise = await harness.startMutation(() =>
        harness.model().toggleGitHubStatus(projectAIssue)
      )

      // Switch to only project B and load page 2 before project A's close finishes.
      await harness.switchRepos([REPO_B.id], 'issues', 'open')
      expect(hasGitHubNumber(harness.model().items, 101)).toBe(true)
      expect(hasGitHubNumber(harness.model().items, 102)).toBe(false)
      const page2 = await harness
        .model()
        .fetchGitHubItemsPage(harness.model().client!, [REPO_B], 1, () => true)
      act(() => {
        harness.model().setGithubPages((pages) => [...pages, page2.items])
        harness.model().setItems((current) => [...current, ...page2.items])
      })
      expect(harness.model().githubPages).toHaveLength(2)
      expect(hasGitHubNumber(harness.model().items, 102)).toBe(true)

      harness.sent.length = 0
      await harness.resolveGitHubUpdate()
      await harness.finishMutation(closePromise)
      await harness.flush()

      expect(harness.sent.some((call) => call.method === 'github.listWorkItems')).toBe(false)
      expect(harness.sent.some((call) => call.method === 'github.countWorkItems')).toBe(false)
      expect(harness.model().githubPages).toHaveLength(2)
      expect(hasGitHubNumber(harness.model().items, 101)).toBe(true)
      expect(hasGitHubNumber(harness.model().items, 102)).toBe(true)
      expect(
        hasGitHubNumber(harness.cachedListItems('issues', 'is:issue is:open', REPO_A.id), 42)
      ).toBe(false)

      // Switching to project B Closed while reopening project A's issue also skips reloading project B.
      await harness.switchRepos([REPO_A.id], 'issues', 'closed')
      const closedA = requireGitHubItem(harness.model().items, 42)
      act(() => harness.model().setActionItem(closedA))
      const reopenPromise = await harness.startMutation(() =>
        harness.model().toggleGitHubStatus(closedA)
      )
      await harness.switchRepos([REPO_B.id], 'issues', 'closed')
      harness.sent.length = 0
      await harness.resolveGitHubUpdate()
      await harness.finishMutation(reopenPromise)
      await harness.flush()
      expect(harness.sent.some((call) => call.method === 'github.listWorkItems')).toBe(false)
      expect(hasGitHubNumber(harness.model().items, 201)).toBe(true)

      // Metadata edits on project A while switched to project B also skip reloading project B.
      await harness.switchRepos([REPO_A.id], 'issues', 'open')
      const openA = requireGitHubItem(harness.model().items, 42)
      act(() => harness.model().setActionItem(openA))
      const metaPromise = await harness.startMutation(() =>
        harness.model().updateGitHubIssueMetadata(openA, { title: 'Renamed in A' })
      )
      await harness.switchRepos([REPO_B.id], 'issues', 'open')
      act(() => {
        harness.model().setGithubPages((pages) => [...pages, page2.items])
        harness.model().setItems((current) => [...current, ...page2.items])
      })
      harness.sent.length = 0
      await harness.resolveGitHubUpdate()
      await harness.finishMutation(metaPromise)
      await harness.flush()
      expect(harness.sent.some((call) => call.method === 'github.listWorkItems')).toBe(false)
      expect(harness.model().githubPages).toHaveLength(2)
      expect(hasGitHubNumber(harness.model().items, 102)).toBe(true)
    } finally {
      harness.unmount()
      harness.queryClient.clear()
    }
  })

  it('still reloads a superset selection and matches case-insensitive / fork-upstream repos accurately', async () => {
    const REPO_TWIN: RepoSummary = {
      id: 'repo-twin',
      displayName: 'core-twin',
      path: '/work/core-twin',
      kind: 'git',
      upstream: { owner: 'Acme', repo: 'Core' }
    }
    const REPO_FORK: RepoSummary = {
      id: 'repo-fork',
      displayName: 'fork',
      path: '/work/fork',
      kind: 'git',
      upstream: { owner: 'Acme', repo: 'Core' }
    }
    const REPO_UPSTREAM: RepoSummary = {
      id: 'repo-upstream',
      displayName: 'core',
      path: '/work/core',
      kind: 'git',
      upstream: { owner: 'acme', repo: 'core' }
    }
    const harness = createStateAwareSyncHarness({
      deferGitHubUpdate: 'before-commit',
      repos: [REPO_A, REPO_B, REPO_TWIN, REPO_FORK, REPO_UPSTREAM],
      initialSelectedRepoIds: [REPO_A.id],
      recordsByRepoId: {
        [REPO_A.id]: [
          makeGitHubRecord(42, 'open', {
            title: 'Project A issue',
            url: 'https://github.com/acme/project-a/issues/42'
          })
        ],
        [REPO_B.id]: [
          makeGitHubRecord(101, 'open', {
            title: 'Project B issue',
            url: 'https://github.com/acme/project-b/issues/101'
          })
        ],
        [REPO_TWIN.id]: [
          makeGitHubRecord(55, 'open', {
            title: 'Upstream issue via twin',
            url: 'https://github.com/Acme/Core/issues/55'
          })
        ],
        [REPO_FORK.id]: [
          makeGitHubRecord(66, 'open', {
            title: 'Fork origin issue',
            url: 'https://github.com/alice/core/issues/66'
          })
        ],
        [REPO_UPSTREAM.id]: [
          makeGitHubRecord(55, 'open', {
            title: 'Upstream issue via upstream',
            url: 'https://github.com/acme/core/issues/55'
          })
        ]
      },
      sourcesByRepoId: {
        [REPO_FORK.id]: {
          issues: { owner: 'alice', repo: 'core' },
          prs: { owner: 'acme', repo: 'core' },
          upstreamCandidate: { owner: 'acme', repo: 'core' }
        },
        [REPO_UPSTREAM.id]: {
          issues: { owner: 'acme', repo: 'core' },
          prs: { owner: 'acme', repo: 'core' },
          upstreamCandidate: null
        }
      }
    })
    try {
      harness.mount()
      await harness.flush()

      // 1. Superset [REPO_A, REPO_B] Closed still reloads when REPO_A's close finishes after switch.
      await harness.switchTab('issues', 'open')
      const issueA = requireGitHubItem(harness.model().items, 42)
      act(() => harness.model().setActionItem(issueA))
      const closeAPromise = await harness.startMutation(() =>
        harness.model().toggleGitHubStatus(issueA)
      )
      await harness.switchRepos([REPO_A.id, REPO_B.id], 'issues', 'closed')
      expect(hasGitHubNumber(harness.model().items, 42)).toBe(false)
      await harness.resolveGitHubUpdate()
      await harness.finishMutation(closeAPromise)
      await harness.flush()
      expect(hasGitHubNumber(harness.model().items, 42)).toBe(true)

      // 2. Closing an Acme/Core issue from REPO_TWIN reloads REPO_UPSTREAM Closed (case-insensitive match).
      await harness.switchRepos([REPO_TWIN.id], 'issues', 'open')
      const twinIssue = requireGitHubItem(harness.model().items, 55)
      act(() => harness.model().setActionItem(twinIssue))
      const closeTwinPromise = await harness.startMutation(() =>
        harness.model().toggleGitHubStatus(twinIssue)
      )
      await harness.switchRepos([REPO_UPSTREAM.id], 'issues', 'closed')
      expect(hasGitHubNumber(harness.model().items, 55)).toBe(false)
      await harness.resolveGitHubUpdate()
      await harness.finishMutation(closeTwinPromise)
      await harness.flush()
      expect(hasGitHubNumber(harness.model().items, 55)).toBe(true)

      // 3. Reopening acme/core#55 from REPO_UPSTREAM skips REPO_FORK Issues when REPO_FORK reads origin (alice/core).
      const closedUpstream = requireGitHubItem(harness.model().items, 55)
      act(() => harness.model().setActionItem(closedUpstream))
      const reopenUpstreamPromise = await harness.startMutation(() =>
        harness.model().toggleGitHubStatus(closedUpstream)
      )
      await harness.switchRepos([REPO_FORK.id], 'issues', 'open')
      harness.sent.length = 0
      await harness.resolveGitHubUpdate()
      await harness.finishMutation(reopenUpstreamPromise)
      await harness.flush()
      expect(harness.sent.some((call) => call.method === 'github.listWorkItems')).toBe(false)
    } finally {
      harness.unmount()
      harness.queryClient.clear()
    }
  })
})
