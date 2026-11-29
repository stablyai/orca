import { taskItemResultKey } from '../item-detail/github-task-identity'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type {
  GitHubIssueSourceError,
  GitHubIssueSourceFallback
} from '../hosted-review/github-work-item-source-errors'
import type { GitHubRepoSlugCacheEntry } from '../project-board/github-project-repo-match'
import { useHostClient } from '../../transport/connection/host-client-hooks'
import { readTaskRepos } from '../repositories/read-task-repos'
import { useHostRepoList } from '../repositories/use-host-repo-list'
import { useQueryClient } from '@tanstack/react-query'
import { useCallback, useMemo, useRef, useState, type SetStateAction } from 'react'
import { reconcileRepoSelection } from '../repositories/hosted-repo-selection'
import { useHostConnectionInputs } from '../../transport/connection/client-context-connection-metrics'
import { useLocalSearchParams } from 'expo-router'
import { useRouteHandoff as useRouter } from '../../navigation/route-handoff'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { type TaskProvider, normalizeVisibleTaskProviders } from '#shared/work-items/task-providers'
import { useHostProtocolGates } from '../../components/host-connection/host-protocol-gates-context'
import { useTaskHostRepos } from '../repositories/use-task-host-repos'
import { DEFAULT_LINEAR_DISPLAY_PROPERTIES } from '../task-list/mobile-tasks-options'
import { useHiddenTaskSources } from '../task-list/hidden-task-sources'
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
  LinearTeam,
  RepoSummary,
  TasksSupportState
} from '../mobile-tasks-provider-detail-types'
import type {
  ActionableTaskItem,
  PendingHostedMerge,
  PendingHostedStateChange,
  HostedMergeStart,
  TaskItem
} from '../mobile-tasks-project-workspace-types'
import { useTaskItemFailures, type SideAction } from '../item-detail/use-task-item-failures'
import { useTaskCreateDraft } from '../item-detail/task-draft-rows'
import { bindTrackerAccount, type TrackerAccountBinding } from '../task-list/tracker-account-host'
import { useMobileJiraConnectionState } from '../providers/jira/use-mobile-jira-connection-state'
import { JIRA_MOBILE_CONNECT_RUNTIME_CAPABILITY } from '#shared/work-items/task-source-runtime-capabilities'

export function useMobileTasksRouteAndItemState() {
  const { hostId } = useLocalSearchParams<{ hostId: string }>()
  const queryClient = useQueryClient()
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
      ? (live) => readTaskRepos(queryClient, hostId, desktopClient, live)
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
  const [pickedCreateSource, setCreateSource] = useState<TaskProvider>('github')
  const [githubMissing, setGithubMissing] = useState(false)
  const [gitlabMissing, setGitlabMissing] = useState(false)
  const [visibleProviders, setVisibleProviders] = useState<TaskProvider[]>(() =>
    normalizeVisibleTaskProviders(undefined)
  )
  const [linearConnected, setLinearConnected] = useState(false)
  const [linearNeedsReconnect, setLinearNeedsReconnect] = useState(false)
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
  const [giteaView, setGiteaView] = useState<GiteaView>('all')
  const [giteaFilter, setGiteaFilter] = useState<GiteaWorkItemFilter>('all')
  const [linearFilter, setLinearFilter] = useState<LinearFilter>('all')
  const [linearGroupBy, setLinearGroupBy] = useState<LinearGroupBy>('status')
  const [linearOrderBy, setLinearOrderBy] = useState<LinearOrderBy>('priority')
  const [linearDisplayProperties, setLinearDisplayProperties] = useState<
    ReadonlySet<LinearDisplayProperty>
  >(() => new Set(DEFAULT_LINEAR_DISPLAY_PROPERTIES))
  const [linearTeamPropertyTouched, setLinearTeamPropertyTouched] = useState(false)
  const [linearWorkspaces, setLinearWorkspaces] = useState<LinearWorkspace[]>([])
  const [selectedLinearWorkspaceId, setLinearWorkspaceId] = useState<string | null>(null)
  const [linearTeams, setLinearTeams] = useState<LinearTeam[]>([])
  const [selectedLinearTeamIds, setSelectedLinearTeamIds] = useState<Set<string>>(new Set())
  const linearWorkspaceIdRef = useRef<string | null>(null)
  // Teams belong to one workspace: another's would filter this one's tasks to nothing.
  const setSelectedLinearWorkspaceId = useCallback((workspaceId: string | null) => {
    if (linearWorkspaceIdRef.current !== workspaceId) {
      linearWorkspaceIdRef.current = workspaceId
      setLinearWorkspaceId(workspaceId)
      setLinearTeams([])
      setSelectedLinearTeamIds(new Set())
    }
  }, [])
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
  const giteaTasksSupported = hostCapabilities.includes(GITEA_MOBILE_TASKS_RUNTIME_CAPABILITY)
  const giteaItemDetailSupported = hostCapabilities.includes(
    GITEA_MOBILE_ITEM_DETAIL_RUNTIME_CAPABILITY
  )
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
  const {
    createDraftRepoId,
    setCreateDraftRepoId,
    createDraftTeamId,
    setCreateDraftTeamId,
    ...createDraft
  } = useTaskCreateDraft(hostId, showCreateTask)
  const [pickedCreateRepoId, setCreateRepoId] = useState<string | null>(null)
  // Kept text goes to the repository it was typed for, not to the first one after Tasks opens again.
  const createRepoId = createDraftRepoId || pickedCreateRepoId
  const keepCreateRepoId = useCallback(
    (repoId: string | null) => {
      setCreateRepoId(repoId)
      setCreateDraftRepoId(repoId ?? '')
    },
    [setCreateDraftRepoId]
  )
  const [pickedCreateTeamId, setCreateTeamId] = useState<string | null>(null)
  // An issue sent again goes to the team it was sent to, not to the first one after Tasks opens again.
  const createTeamId = createDraftTeamId || pickedCreateTeamId
  const keepCreateTeamId = useCallback(
    (teamId: string) => {
      setCreateTeamId(teamId)
      setCreateDraftTeamId(teamId)
    },
    [setCreateDraftTeamId]
  )
  const [creatingTask, setCreatingTask] = useState(false)
  const [loading, setLoading] = useState(false)
  // False until a list read settles, so an unread list is not shown as an empty one.
  const [taskListSettled, setTaskListSettled] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const [tasksSupportState, setTasksSupportState] = useState<TasksSupportState>({
    kind: 'unknown',
    client: null
  })
  const [error, setListError] = useState('')
  const { itemFailures, failItem, clearItemFailure } = useTaskItemFailures(hostId)
  // An item's failure is kept under its name; without an item the text is the list's own.
  const setError = useCallback(
    (
      update: SetStateAction<string>,
      item?: ActionableTaskItem,
      action?: SideAction,
      wanted?: string
    ) => {
      if (item) {
        failItem(item, typeof update === 'function' ? update('') : update, action, wanted)
      } else {
        setListError(update)
      }
    },
    [failItem]
  )
  // An action on an item starts with nothing said about it, and the list's error read.
  const clearErrors = useCallback(
    (item: ActionableTaskItem) => {
      setListError('')
      clearItemFailure(taskItemResultKey(item))
    },
    [clearItemFailure]
  )
  const [copiedLinkKey, setCopiedLinkKey] = useState<string | null>(null)
  const copiedLinkResetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const [expandedResolvedCommentGroups, setExpandedResolvedCommentGroups] = useState<Set<string>>(
    () => new Set()
  )
  const [mergeMethodTaskItem, setMergeMethodTaskItem] = useState<HostedMergeStart | null>(null)
  const [pendingHostedMerge, setPendingHostedMerge] = useState<PendingHostedMerge | null>(null)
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
    createSource: createDraft.createDraftSource ?? pickedCreateSource,
    setCreateSource,
    githubMissing,
    setGithubMissing,
    gitlabMissing,
    setGitlabMissing,
    provider,
    setProvider,
    visibleProviders,
    setVisibleProviders,
    linearConnected,
    setLinearConnected,
    linearNeedsReconnect,
    setLinearNeedsReconnect,
    jiraConnection,
    setJiraConnection,
    jiraStatusRequestIdRef,
    githubMode,
    setGithubMode,
    githubKind,
    setGithubKind,
    selectedGitLabTodoRepoId,
    setSelectedGitLabTodoRepoId,
    giteaView,
    setGiteaView,
    giteaFilter,
    setGiteaFilter,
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
    selectedLinearTeamIds,
    setSelectedLinearTeamIds,
    defaultLinearTeamSelectionRef,
    showLinearConnect,
    setShowLinearConnect,
    linearAccountBindingRef,
    bindLinearAccountHost,
    jiraConnectSupported,
    giteaTasksSupported,
    giteaItemDetailSupported,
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
    keepCreateRepoId,
    createTeamId,
    setCreateTeamId,
    keepCreateTeamId,
    linearTeams,
    setLinearTeams,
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
    setError,
    clearErrors,
    itemFailures,
    clearItemFailure,
    mergeMethodTaskItem,
    setMergeMethodTaskItem,
    pendingHostedMerge,
    setPendingHostedMerge,
    pendingHostedStateChange,
    setPendingHostedStateChange,
    copiedLinkKey,
    setCopiedLinkKey,
    copiedLinkResetTimerRef,
    expandedResolvedCommentGroups,
    setExpandedResolvedCommentGroups
  }
}

export type RouteAndItemStateModel = ReturnType<typeof useMobileTasksRouteAndItemState>
