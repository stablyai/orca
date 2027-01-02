import { useCallback, useDeferredValue, useEffect, useMemo, useSyncExternalStore } from 'react'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import type { AppState } from '@/store/types'
import type { RuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { useAppStoreWithHostStatuses } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { isRunningActivityState } from '../events/activity-event-state'
import {
  useAgentPaneThreadsDefaultHostId,
  type AgentPaneThreadsStoreData
} from './use-agent-pane-thread-store-data'
import {
  getActivityThreadInputs,
  readActivityInboxThreadSnapshot,
  readActivityThreadSnapshot,
  subscribeActivityThreads,
  type ActivityThreadSnapshot
} from './activity-thread-projection'
import { classifyChildAgents } from './activity-thread-child-agent'
import type { HiddenChildClearScope } from '../thread-list/activity-clear-completed'
import { holdInboxOverflowThreads } from './activity-inbox-overflow-threads'
import {
  EMPTY_PAIRED_DEVICE_IDS_BY_ENVIRONMENT,
  getPairedDeviceIdsByEnvironment
} from '../../../../../shared/workspace-view/workspace-creator-visibility'
import {
  filterThreadsByActivityScope,
  resolveActivityScopeRepoIds
} from '../thread-list/activity-scope-filter'
import {
  createActivityThreadSearchMatcher,
  buildActivityThreadGroups,
  buildActivityProjectGroups,
  isActivitySearchQueryTooLarge
} from '../thread-list/activity-thread-grouping'
import type {
  ActivityGroupBy,
  ThreadReadFilter
} from '../../../../../shared/agent-status/presentation/agents-view-thread-filters'
import type { ActivityThreadGroup, AgentPaneThread } from './activity-thread-types'

const EMPTY_CHILD_CLASSIFICATION: {
  parentPaneKeyByChild: ReadonlyMap<string, string>
  hidden: ReadonlySet<string>
} = {
  parentPaneKeyByChild: new Map(),
  hidden: new Set()
}
const EMPTY_THREADS: AgentPaneThread[] = []
const EMPTY_GROUPS: ActivityThreadGroup[] = []

const selectPairedHostStatusesIfFiltered = (s: AppState, statuses: RuntimeStatuses) =>
  s.agentsHideWorkspacesFromOtherDevices ? statuses : null

/** Partition scope-visible threads into displayed rows and children hidden solely by child folding. */
export function partitionVisibleActivityThreads(args: {
  scopeVisibleThreads: readonly AgentPaneThread[]
  readFilter: ThreadReadFilter
  query: string
  effectiveSelectedPaneKey: string | null
  showChildAgents: boolean
  hiddenChildAgentPaneKeys: ReadonlySet<string>
}): {
  visibleThreads: AgentPaneThread[]
  hiddenChildCandidates: AgentPaneThread[]
} {
  const {
    scopeVisibleThreads,
    readFilter,
    query,
    effectiveSelectedPaneKey,
    showChildAgents,
    hiddenChildAgentPaneKeys
  } = args
  const normalizedQuery = isActivitySearchQueryTooLarge(query) ? null : query.trim().toLowerCase()
  const matchesSearchQuery =
    normalizedQuery === null ? null : createActivityThreadSearchMatcher(normalizedQuery)
  const visibleThreads: AgentPaneThread[] = []
  const hiddenChildCandidates: AgentPaneThread[] = []
  if (matchesSearchQuery === null) {
    return { visibleThreads, hiddenChildCandidates }
  }
  for (const thread of scopeVisibleThreads) {
    // Keep live agents and the selected row visible after marking read; migration blocks are unavailable.
    if (
      readFilter === 'unread' &&
      !thread.unread &&
      (!isRunningActivityState(thread.currentAgentState) ||
        thread.migrationUnsupportedPtyId !== undefined) &&
      thread.paneKey !== effectiveSelectedPaneKey
    ) {
      continue
    }
    if (!matchesSearchQuery(thread)) {
      continue
    }
    // Why: child agents (e.g. dispatched orchestration workers) are hidden by default to keep top-level agent views focused on root tasks; a live child always keeps its own row.
    if (
      !showChildAgents &&
      hiddenChildAgentPaneKeys.has(thread.paneKey) &&
      thread.paneKey !== effectiveSelectedPaneKey
    ) {
      hiddenChildCandidates.push(thread)
      continue
    }
    visibleThreads.push(thread)
  }
  return { visibleThreads, hiddenChildCandidates }
}

export function useActivityThreadInputs(mode: 'all' | 'live' | 'history', readsOverflow: boolean) {
  const subscribe = useCallback(
    (listener: () => void) => subscribeActivityThreads(mode, listener),
    [mode]
  )
  const getInputs = useCallback(() => getActivityThreadInputs(mode), [mode])
  const inputs = useSyncExternalStore(subscribe, getInputs)
  useEffect(() => (readsOverflow ? holdInboxOverflowThreads() : undefined), [readsOverflow])
  return inputs
}

/** Every Activity thread before any view filter, read from the window's shared projection. */
export function useAllAgentPaneThreads({
  badgeOnly = false,
  inbox = false
}: {
  badgeOnly?: boolean
  /** Also read panes past the history budget, which only the inbox lists. */
  inbox?: boolean
} = {}): ActivityThreadSnapshot {
  const mode = badgeOnly ? 'live' : 'all'
  const readsOverflow = inbox && mode === 'all'
  const inputs = useActivityThreadInputs(mode, readsOverflow)
  return readsOverflow
    ? readActivityInboxThreadSnapshot(inputs)
    : readActivityThreadSnapshot(mode, inputs)
}

/** Shared Activity/sidebar pipeline: store data to events, threads, filters and groups. */
export function useAgentPaneThreads(args: {
  query: string
  readFilter: ThreadReadFilter
  groupBy: ActivityGroupBy
  selectedPaneKey: string | null
  showChildAgents?: boolean
  /** Prepare only live badge rows, omitting list groups and bulk-action sets. */
  badgeOnly?: boolean
}): {
  storeData: AgentPaneThreadsStoreData
  allThreads: AgentPaneThread[]
  selectedPaneKeyIsLive: boolean
  effectiveSelectedPaneKey: string | null
  /** Active view filters apply here, except the selected row stays exempt from the unread filter; destructive Clear completed acts only on these rows and the finished children folded under them. */
  visibleThreads: AgentPaneThread[]
  /** Filter-matching children hidden solely by child folding, cascaded when their cleared visible ancestor disappears. */
  hiddenChildClearScope: HiddenChildClearScope | undefined
  /** Badge-coherent threads after child classification; ignore transient search/scope/read filters so Mark all read can clear the badge. */
  markAllReadThreads: AgentPaneThread[]
  visibleThreadGroups: ActivityThreadGroup[]
} {
  const {
    query,
    readFilter,
    groupBy,
    selectedPaneKey,
    showChildAgents = false,
    badgeOnly = false
  } = args
  const agentsVisibleHostIds = useAppStoreKey('agentsVisibleHostIds')
  const agentsFilterRepoIds = useAppStoreKey('agentsFilterRepoIds')
  const hideWorkspacesFromOtherDevices = useAppStoreKey('agentsHideWorkspacesFromOtherDevices')
  const hideAutomationGeneratedWorkspaces = useAppStoreKey(
    'agentsHideAutomationGeneratedWorkspaces'
  )
  const hideCliCreatedWorkspaces = useAppStoreKey('agentsHideCliCreatedWorkspaces')
  const runtimeEnvironments = useAppStoreFields(
    ['agentsHideWorkspacesFromOtherDevices', 'runtimeEnvironments'],
    (s) => (s.agentsHideWorkspacesFromOtherDevices ? s.runtimeEnvironments : null)
  )
  const pairedHostStatuses = useAppStoreWithHostStatuses(selectPairedHostStatusesIfFiltered)
  const pairedDeviceIdsByEnvironment = useMemo(
    () =>
      runtimeEnvironments && pairedHostStatuses
        ? getPairedDeviceIdsByEnvironment(runtimeEnvironments, pairedHostStatuses)
        : EMPTY_PAIRED_DEVICE_IDS_BY_ENVIRONMENT,
    [runtimeEnvironments, pairedHostStatuses]
  )
  const { storeData: unscopedStoreData, allThreads } = useAllAgentPaneThreads({ badgeOnly })
  const defaultHostId = useAgentPaneThreadsDefaultHostId()
  const storeData = useMemo(
    () => ({ ...unscopedStoreData, defaultHostId }),
    [unscopedStoreData, defaultHostId]
  )

  const selectedPaneKeyIsLive =
    selectedPaneKey === null || allThreads.some((thread) => thread.paneKey === selectedPaneKey)
  const effectiveSelectedPaneKey = selectedPaneKeyIsLive ? selectedPaneKey : null

  // Why scope runs before the per-view filters: host/project/origin scope must stay separate
  // from unread/search narrowing.
  const { threads: scopeVisibleThreads } = useMemo(
    () =>
      filterThreadsByActivityScope({
        threads: allThreads,
        scope: {
          visibleHostIds: agentsVisibleHostIds,
          filterRepoIds: resolveActivityScopeRepoIds(agentsFilterRepoIds, storeData.repoMap),
          defaultHostId: storeData.defaultHostId,
          hideWorkspacesFromOtherDevices,
          pairedDeviceIdsByEnvironment,
          hideAutomationGeneratedWorkspaces,
          hideCliCreatedWorkspaces
        },
        exemptPaneKey: effectiveSelectedPaneKey
      }),
    [
      allThreads,
      agentsVisibleHostIds,
      agentsFilterRepoIds,
      storeData.repoMap,
      storeData.defaultHostId,
      hideWorkspacesFromOtherDevices,
      pairedDeviceIdsByEnvironment,
      hideAutomationGeneratedWorkspaces,
      hideCliCreatedWorkspaces,
      effectiveSelectedPaneKey
    ]
  )

  // Classify children over all threads so scoped-out parents do not orphan workers; skip when children are shown.
  const childAgentClassification = useMemo(
    () =>
      badgeOnly || showChildAgents ? EMPTY_CHILD_CLASSIFICATION : classifyChildAgents(allThreads),
    [allThreads, showChildAgents, badgeOnly]
  )
  const hiddenChildAgentPaneKeys = childAgentClassification.hidden

  // Defer list filtering while typed input updates at full priority.
  const deferredQuery = useDeferredValue(query)
  const { visibleThreads, hiddenChildCandidates } = useMemo(
    () =>
      partitionVisibleActivityThreads({
        scopeVisibleThreads,
        readFilter,
        query: deferredQuery,
        effectiveSelectedPaneKey,
        showChildAgents,
        hiddenChildAgentPaneKeys
      }),
    [
      scopeVisibleThreads,
      readFilter,
      deferredQuery,
      effectiveSelectedPaneKey,
      showChildAgents,
      hiddenChildAgentPaneKeys
    ]
  )

  const hiddenChildClearScope = useMemo<HiddenChildClearScope | undefined>(
    () =>
      hiddenChildCandidates.length > 0
        ? {
            hiddenCandidates: hiddenChildCandidates,
            parentPaneKeyByChild: childAgentClassification.parentPaneKeyByChild
          }
        : undefined,
    [hiddenChildCandidates, childAgentClassification.parentPaneKeyByChild]
  )

  const markAllReadThreads = useMemo(
    () =>
      badgeOnly
        ? EMPTY_THREADS
        : allThreads.filter(
            (thread) =>
              showChildAgents ||
              !hiddenChildAgentPaneKeys.has(thread.paneKey) ||
              thread.paneKey === effectiveSelectedPaneKey
          ),
    [allThreads, showChildAgents, hiddenChildAgentPaneKeys, effectiveSelectedPaneKey, badgeOnly]
  )

  const { projectGroups } = storeData
  const visibleThreadGroups = useMemo(() => {
    if (badgeOnly) {
      return EMPTY_GROUPS
    }
    return groupBy === 'project'
      ? buildActivityProjectGroups(visibleThreads, projectGroups)
      : buildActivityThreadGroups(visibleThreads, groupBy)
  }, [visibleThreads, groupBy, badgeOnly, projectGroups])

  return {
    storeData,
    allThreads,
    selectedPaneKeyIsLive,
    effectiveSelectedPaneKey,
    visibleThreads,
    hiddenChildClearScope,
    markAllReadThreads,
    visibleThreadGroups
  }
}
