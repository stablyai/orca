import { taskItemIdentity, useMobileTasksSelection } from '../item-detail/github-task-identity'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type {
  GitHubIssueSourceError,
  GitHubIssueSourceFallback
} from '../hosted-review/github-work-item-source-errors'
import type { GitHubRepoSlugCacheEntry } from '../project-board/github-project-repo-match'
import { useHostClient } from '../../transport/connection/host-client-hooks'
import { useHostRepoList } from '../repositories/use-host-repo-list'
import { useCallback, useMemo, useRef, useState, type SetStateAction } from 'react'
import { reconcileRepoSelection } from '../repositories/hosted-repo-selection'
import { useHostConnectionInputs } from '../../transport/connection/client-context-connection-metrics'
import { useLocalSearchParams } from 'expo-router'
import { useRouteHandoff as useRouter } from '../../navigation/route-handoff'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import {
  type TaskProvider,
  normalizeVisibleTaskProviders
} from '../../../../src/shared/work-items/task-providers'
import { newTabRepoListRead } from '../../session/agent-launch/mobile-runtime-repo-operations'
import { useHostProtocolGates } from '../../components/host-connection/host-protocol-gates-context'
import { useTaskHostRepos } from '../repositories/use-task-host-repos'
import { DEFAULT_LINEAR_DISPLAY_PROPERTIES } from '../task-list/mobile-tasks-options'
import { useHiddenTaskSources } from '../task-list/hidden-task-sources'
import { useLinearTeamLists } from '../task-list/use-linear-workspace-context'
import { taskBaseQuery, type TasksView, type TaskState } from '../task-list/task-view'
import type {
  GitHubTaskKind,
  LinearDisplayProperty,
  LinearFilter,
  LinearGroupBy,
  LinearOrderBy,
  LinearWorkspace,
  TaskResumeState,
  TaskSort
} from '../mobile-tasks-view-state-types'
import type {
  GitHubRepoSources,
  RepoSummary,
  TasksSupportState
} from '../mobile-tasks-provider-detail-types'
import type {
  ActionableTaskItem,
  PendingHostedMerge,
  PendingHostedStateChange,
  PendingProjectGitHubMerge,
  HostedMergeStart,
  ProjectMergeStart,
  TaskItem
} from '../mobile-tasks-project-workspace-types'
import { useMobileTasksItemState } from '../item-detail/use-mobile-tasks-item-state'
import { useTaskCommentDraft, useTaskCreateDraft } from '../item-detail/task-draft-rows'
import { bindTrackerAccount, type TrackerAccountBinding } from '../task-list/tracker-account-host'
import { useMobileJiraConnectionState } from '../providers/jira/use-mobile-jira-connection-state'
import { JIRA_MOBILE_CONNECT_RUNTIME_CAPABILITY } from '../../../../src/shared/work-items/task-source-runtime-capabilities'

const MAX_TASK_ERRORS = 8
type TaskFailure = {
  error: string
  errorItemKey?: string
  itemErrors?: ReadonlyMap<string, { message: string; action?: 'copy' }>
}

// The list shows the latest failure. Late replies must not erase another task's banner.
function taskFailure(
  current: TaskFailure,
  update: SetStateAction<string>,
  item?: ActionableTaskItem,
  action?: 'copy'
): TaskFailure {
  const error = typeof update === 'function' ? update(current.error) : update
  if (typeof update === 'function' && error === current.error) {
    return current
  }
  if (!item) {
    return error === current.error && !current.itemErrors ? current : { error }
  }
  const key = taskItemIdentity(item)
  const prior = current.itemErrors?.get(key)
  if (error === current.error && key === current.errorItemKey && prior?.action === action) {
    return current
  }
  if (!error && (!prior || prior.action !== action)) {
    return current
  }
  const itemErrors = new Map(current.itemErrors)
  itemErrors.delete(key)
  if (!error) {
    const latest = [...itemErrors].at(-1)
    return latest
      ? { error: latest[1].message, errorItemKey: latest[0], itemErrors }
      : { error: '' }
  }
  itemErrors.set(key, { message: error, action })
  if (itemErrors.size > MAX_TASK_ERRORS) {
    itemErrors.delete(itemErrors.keys().next().value ?? '')
  }
  return { error, errorItemKey: key, itemErrors }
}

export function useMobileTasksRouteAndItemState() {
  const { hostId } = useLocalSearchParams<{ hostId: string }>()
  const router = useRouter()
  const insets = useSafeAreaInsets()
  const { client: desktopClient, state: connState } = useHostClient(hostId)
  const { hostCapabilities } = useHostProtocolGates()
  const connectionInputs = useHostConnectionInputs(hostId)
  const clientRef = useRef<RpcClient | null>(null)
  const loadGenerationRef = useRef(0)
  const taskResumeRef = useRef<TaskResumeState>({})
  const repoList = useHostRepoList<RepoSummary>(
    desktopClient,
    desktopClient && connState === 'connected'
      ? async () => {
          const reply = await newTabRepoListRead.request(desktopClient, { deferInlineIcons: true })
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Preserve the established response shape at this boundary.
          return newTabRepoListRead.interpret(reply) as RepoSummary[]
        }
      : null
  )
  // One routed client sends each server repo’s calls to its owner.
  const { client, repos, serverRepoList, repoListEnsureLoaded, repoListReload, repoHostLabels } =
    useTaskHostRepos({
      hostId,
      desktopClient,
      connState,
      hostCapabilities,
      desktopRepoList: repoList
    })
  const [tasksView, setTasksView] = useState<TasksView>('for-you')
  const [taskState, setTaskState] = useState<TaskState>('open')
  const { hiddenSources, setHiddenSources } = useHiddenTaskSources()
  // GitHub's paged list backs Issues and Pull requests; a board names its own source.
  const [provider, setProvider] = useState<TaskProvider>('github')
  const [createSource, setCreateSource] = useState<TaskProvider>('github')
  const [gitlabMissing, setGitlabMissing] = useState(false)
  const [visibleProviders, setVisibleProviders] = useState<TaskProvider[]>(() =>
    normalizeVisibleTaskProviders(undefined)
  )
  const [linearConnected, setLinearConnected] = useState(false)
  const [jiraConnection, setJiraConnection] = useMobileJiraConnectionState(client, connState)
  const jiraStatusRequestIdRef = useRef(0)
  const [githubMode, setGithubMode] = useState<'items' | 'project'>('items')
  const [githubKind, setGithubKind] = useState<GitHubTaskKind>('issues')
  const [selectedGitLabTodoRepoId, setSelectedGitLabTodoRepoId] = useState<string | null>(null)
  const [todoSourceHostId, setTodoSourceHostId] = useState(hostId)
  if (todoSourceHostId !== hostId) {
    setTodoSourceHostId(hostId)
    setSelectedGitLabTodoRepoId(null)
  }
  const [linearFilter, setLinearFilter] = useState<LinearFilter>('all')
  const [linearGroupBy, setLinearGroupBy] = useState<LinearGroupBy>('none')
  const [linearOrderBy, setLinearOrderBy] = useState<LinearOrderBy>('priority')
  const [linearDisplayProperties, setLinearDisplayProperties] = useState<
    ReadonlySet<LinearDisplayProperty>
  >(() => new Set(DEFAULT_LINEAR_DISPLAY_PROPERTIES))
  const [linearTeamPropertyTouched, setLinearTeamPropertyTouched] = useState(false)
  const [linearWorkspaces, setLinearWorkspaces] = useState<LinearWorkspace[]>([])
  const [selectedLinearWorkspaceId, setLinearWorkspaceId] = useState<string | null>(null)
  const [activeLinearWorkspaceId, setActiveLinearWorkspaceId] = useState<string | null>(null)
  const linearTeamLists = useLinearTeamLists()
  const { setLinearTeams } = linearTeamLists
  const [selectedLinearTeamIds, setSelectedLinearTeamIds] = useState<Set<string>>(new Set())
  const linearWorkspaceIdRef = useRef<string | null>(null)
  // Teams belong to one workspace: another's would filter this one's tasks to nothing.
  const setSelectedLinearWorkspaceId = useCallback(
    (workspaceId: string | null) => {
      if (linearWorkspaceIdRef.current !== workspaceId) {
        linearWorkspaceIdRef.current = workspaceId
        setLinearWorkspaceId(workspaceId)
        setLinearTeams([])
        setSelectedLinearTeamIds(new Set())
      }
    },
    [setLinearTeams]
  )
  const defaultLinearTeamSelectionRef = useRef<string[] | null>(null)
  const [showLinearConnect, setShowLinearConnect] = useState(false)
  const linearAccountBindingRef = useRef<TrackerAccountBinding | null>(null)
  // Called as Linear setup opens; its connect and workspace switch go only to that confirmed host.
  const bindLinearAccountHost = useCallback(() => {
    linearAccountBindingRef.current = client
      ? bindTrackerAccount(client, hostCapabilities, hostId)
      : null
  }, [client, hostCapabilities, hostId])
  const jiraConnectSupported = hostCapabilities.includes(JIRA_MOBILE_CONNECT_RUNTIME_CAPABILITY)
  const [showJiraConnect, setShowJiraConnect] = useState(false)
  const jiraAccountBindingRef = useRef<TrackerAccountBinding | null>(null)
  // Called as Jira setup opens; its connect and the status read after it share one host.
  const bindJiraAccountHost = useCallback(() => {
    jiraAccountBindingRef.current = client
      ? bindTrackerAccount(client, hostCapabilities, hostId)
      : null
  }, [client, hostCapabilities, hostId])
  const [linearApiKeyDraft, setLinearApiKeyDraft] = useState('')
  const [linearConnectState, setLinearConnectState] = useState<'idle' | 'connecting' | 'error'>(
    'idle'
  )
  const [linearConnectError, setLinearConnectError] = useState('')
  const [taskSort, setTaskSort] = useState<TaskSort>('updated')
  const [selectedRepoIds, setSelectedRepoIds] = useState<Set<string>>(new Set())
  // Readers narrow saved ids without pruning; only user edits may drop temporarily absent server repos.
  const effectiveRepoKey = useMemo(
    () => [...reconcileRepoSelection(repos, [...selectedRepoIds])].sort().join('\n'),
    [repos, selectedRepoIds]
  )
  const effectiveRepoIds = useMemo(
    (): ReadonlySet<string> => new Set(effectiveRepoKey ? effectiveRepoKey.split('\n') : []),
    [effectiveRepoKey]
  )
  const [items, setItems] = useState<TaskItem[]>([])
  const [githubPages, setGithubPages] = useState<
    Array<Extract<TaskItem, { provider: 'github' }>[]>
  >([])
  const [githubCountedTotalPages, setGithubCountedTotalPages] = useState<number | null>(null)
  const [githubPaginationLoading, setGithubPaginationLoading] = useState(false)
  const [githubRepoSources, setGithubRepoSources] = useState<Record<string, GitHubRepoSources>>({})
  const [githubSourceErrors, setGithubSourceErrors] = useState<GitHubIssueSourceError[]>([])
  const [githubSourceFallbacks, setGithubSourceFallbacks] = useState<GitHubIssueSourceFallback[]>(
    []
  )
  const [retryingGithubSourceRepoPaths, setRetryingGithubSourceRepoPaths] = useState<Set<string>>(
    new Set()
  )
  const [githubRepoSlugCache, setGithubRepoSlugCache] = useState<
    Record<string, GitHubRepoSlugCacheEntry | undefined>
  >({})
  const [query, setQuery] = useState(taskBaseQuery('issues', 'open'))
  const [appliedQuery, setAppliedQuery] = useState(taskBaseQuery('issues', 'open'))
  const [showFilterSheet, setShowFilterSheet] = useState(false)
  const [showCreateTask, setShowCreateTask] = useState(false)
  const [showCreateTargetPicker, setShowCreateTargetPicker] = useState(false)
  const createDraft = useTaskCreateDraft(showCreateTask)
  const [createRepoId, setCreateRepoId] = useState<string | null>(null)
  const [creatingTask, setCreatingTask] = useState(false)
  const [loading, setLoading] = useState(false)
  // False until a list read settles, so an unread list is not shown as an empty one.
  const [taskListSettled, setTaskListSettled] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const [tasksSupportState, setTasksSupportState] = useState<TasksSupportState>({
    kind: 'unknown',
    client: null
  })
  const [{ error, itemErrors }, setFailure] = useState<TaskFailure>({ error: '' })
  const setError = useCallback(
    (update: SetStateAction<string>, item?: ActionableTaskItem, action?: 'copy') => {
      setFailure((current) => taskFailure(current, update, item, action))
    },
    []
  )
  const itemState = useMobileTasksItemState()
  const itemSelection = useMobileTasksSelection(
    client,
    itemState.readDetailPayload,
    itemState.reconcilePrFileConnection
  )
  const [itemCommentDraft, setItemCommentDraft] = useTaskCommentDraft(itemSelection.actionItem)
  const [mergeMethodTaskItem, setMergeMethodTaskItem] = useState<HostedMergeStart | null>(null)
  const [mergeMethodProjectRow, setMergeMethodProjectRow] = useState<ProjectMergeStart | null>(null)
  const [pendingHostedMerge, setPendingHostedMerge] = useState<PendingHostedMerge | null>(null)
  const [pendingProjectGitHubMerge, setPendingProjectGitHubMerge] =
    useState<PendingProjectGitHubMerge | null>(null)
  const [pendingHostedStateChange, setPendingHostedStateChange] =
    useState<PendingHostedStateChange | null>(null)
  return {
    hostId,
    router,
    insets,
    client,
    desktopClient,
    hostCapabilities,
    connState,
    connectionInputs,
    lastConnectedAt: connectionInputs.lastConnectedAt,
    clientRef,
    loadGenerationRef,
    taskResumeRef,
    repoList,
    repos,
    serverRepoList,
    repoHostLabels,
    repoListEnsureLoaded,
    repoListReload,
    tasksView,
    setTasksView,
    taskState,
    setTaskState,
    hiddenSources,
    setHiddenSources,
    createSource,
    setCreateSource,
    gitlabMissing,
    setGitlabMissing,
    provider,
    setProvider,
    visibleProviders,
    setVisibleProviders,
    linearConnected,
    setLinearConnected,
    jiraConnection,
    setJiraConnection,
    jiraStatusRequestIdRef,
    githubMode,
    setGithubMode,
    githubKind,
    setGithubKind,
    selectedGitLabTodoRepoId,
    setSelectedGitLabTodoRepoId,
    linearFilter,
    setLinearFilter,
    linearGroupBy,
    setLinearGroupBy,
    linearOrderBy,
    setLinearOrderBy,
    linearDisplayProperties,
    setLinearDisplayProperties,
    linearTeamPropertyTouched,
    setLinearTeamPropertyTouched,
    linearWorkspaces,
    setLinearWorkspaces,
    selectedLinearWorkspaceId,
    setSelectedLinearWorkspaceId,
    activeLinearWorkspaceId,
    setActiveLinearWorkspaceId,
    selectedLinearTeamIds,
    setSelectedLinearTeamIds,
    defaultLinearTeamSelectionRef,
    showLinearConnect,
    setShowLinearConnect,
    linearAccountBindingRef,
    bindLinearAccountHost,
    jiraConnectSupported,
    showJiraConnect,
    setShowJiraConnect,
    jiraAccountBindingRef,
    bindJiraAccountHost,
    linearApiKeyDraft,
    setLinearApiKeyDraft,
    linearConnectState,
    setLinearConnectState,
    linearConnectError,
    setLinearConnectError,
    taskSort,
    setTaskSort,
    selectedRepoIds,
    effectiveRepoIds,
    setSelectedRepoIds,
    items,
    setItems,
    githubPages,
    setGithubPages,
    githubCountedTotalPages,
    setGithubCountedTotalPages,
    githubPaginationLoading,
    setGithubPaginationLoading,
    githubRepoSources,
    setGithubRepoSources,
    githubSourceErrors,
    setGithubSourceErrors,
    githubSourceFallbacks,
    setGithubSourceFallbacks,
    retryingGithubSourceRepoPaths,
    setRetryingGithubSourceRepoPaths,
    githubRepoSlugCache,
    setGithubRepoSlugCache,
    query,
    setQuery,
    appliedQuery,
    setAppliedQuery,
    showFilterSheet,
    setShowFilterSheet,
    showCreateTask,
    setShowCreateTask,
    showCreateTargetPicker,
    setShowCreateTargetPicker,
    ...createDraft,
    createRepoId,
    setCreateRepoId,
    ...linearTeamLists,
    creatingTask,
    setCreatingTask,
    loading,
    setLoading,
    taskListSettled,
    setTaskListSettled,
    refreshing,
    setRefreshing,
    tasksSupportState,
    setTasksSupportState,
    error,
    itemErrors,
    setError,
    ...itemSelection,
    mergeMethodTaskItem,
    setMergeMethodTaskItem,
    mergeMethodProjectRow,
    setMergeMethodProjectRow,
    pendingHostedMerge,
    setPendingHostedMerge,
    pendingProjectGitHubMerge,
    setPendingProjectGitHubMerge,
    pendingHostedStateChange,
    setPendingHostedStateChange,
    ...itemState,
    itemCommentDraft,
    setItemCommentDraft
  }
}

export type RouteAndItemStateModel = ReturnType<typeof useMobileTasksRouteAndItemState>
