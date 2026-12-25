import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import type { TaskProvider } from '../../../../src/shared/work-items/task-providers'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { useMobileTasksSelection } from '../item-detail/github-task-identity'
import type { GitHubRepoSources } from '../mobile-tasks-provider-detail-types'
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
import {
  createProjectEditSyncRpc,
  NOOP,
  type ProjectEditSyncHarnessOptions
} from './task-stream-project-edit-sync.test-fixture'
import type { TaskState, TasksView } from './task-view'
import { useMobileTasksProviderLoadActions } from './use-mobile-tasks-provider-load-actions'
import { useMobileTasksTaskListLoading } from './use-mobile-tasks-task-list-loading'
import { useTaskStreams } from './use-task-streams'

const NOOP_SETTERS = {
  setDetailPayload: NOOP,
  setExpandedPrFilePath: NOOP,
  setGithubCountedTotalPages: NOOP,
  setGithubProjectTable: NOOP,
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

export function projectRow(
  id: string,
  number: number,
  itemType: 'ISSUE' | 'PULL_REQUEST' = 'ISSUE',
  repository = 'acme/app'
): GitHubProjectRow {
  return {
    id,
    itemType,
    content: {
      number,
      title: itemType === 'ISSUE' ? `Board issue #${number}` : `Board PR #${number}`,
      body: '',
      url:
        itemType === 'ISSUE'
          ? `https://github.com/${repository}/issues/${number}`
          : `https://github.com/${repository}/pull/${number}`,
      state: 'OPEN',
      isDraft: itemType === 'PULL_REQUEST' ? false : null,
      repository,
      labels: [],
      assignees: [{ login: 'alice', name: null }]
    },
    updatedAt: '2026-12-20T00:00:00Z'
  }
}

export function createProjectEditSyncHarness(options?: ProjectEditSyncHarnessOptions) {
  const rpc = createProjectEditSyncRpc(options)
  const { client, repos, sent, linearTask } = rpc
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const selectedRepoIds = new Set(repos.map((repo) => repo.id))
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
    const [githubPages, setGithubPages] = useState<Extract<TaskItem, { provider: 'github' }>[][]>(
      []
    )
    const [githubRepoSources, setGithubRepoSources] = useState<Record<string, GitHubRepoSources>>(
      {}
    )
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
    const updateViewState = useCallback(
      (view: TasksView, state: TaskState = 'open', nextProvider: TaskProvider = 'github') => {
        setTasksView(view)
        setTaskState(state)
        setProvider(nextProvider)
      },
      []
    )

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
      findProjectRowRepo: options?.findProjectRowRepo ?? (() => repos[0] ?? null),
      githubKind,
      githubMode,
      githubPages,
      githubRepoSources,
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
      repos,
      serverRepoList: repos,
      ...NOOP_SETTERS,
      setError,
      setGithubPages,
      setGithubRepoSources,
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
    return {
      ...fileMerge,
      ...linearActions,
      error,
      githubPages,
      setGithubPages,
      updateViewState
    }
  }

  function Harness() {
    const snapshot = useHarness()
    useLayoutEffect(() => {
      latest = snapshot
      setViewState = snapshot.updateViewState
    })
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
        !latest.refreshing &&
        !latest.revalidating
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
    setHoldGitHubBatch: rpc.setHoldGitHubBatch,
    releaseGitHubBatch: async () => {
      rpc.setHoldGitHubBatch(false)
      await release(rpc.pendingGitHubBatch)
    },
    setHoldLinearList: rpc.setHoldLinearList,
    releaseLinearList: async () => {
      rpc.setHoldLinearList(false)
      await release(rpc.pendingLinearList)
    },
    resolveDeferredProjectUpdate: async () => {
      const next = rpc.takeProjectUpdate()
      if (next) {
        await release([next])
      }
    },
    resolveDeferredLinearCreate: async () => {
      const next = rpc.takeLinearCreate()
      if (next) {
        await release([next])
      }
    },
    bumpConnectionGeneration: rpc.bumpConnectionGeneration,
    addOpenGitHubIssue: rpc.addOpenGitHubIssue,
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

export async function withProjectEditSyncHarness(
  options: ProjectEditSyncHarnessOptions | undefined,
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
