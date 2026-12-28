import { useAppViewExternalStore } from '@/store/retained-views/app-state-view'
import { useMemo } from 'react'
import { useShallow } from '@/store/shallow'
import { useBots } from '@/lib/bot-catalog'
import { useBotGroups } from '@/lib/bot-group-list'
import { getIndexedRepoMap } from '@/store/repos/repository-catalog-index'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import {
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import { isHome } from '#shared/bots/workspaces/bot-homes'
import {
  getWorktreeExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '#shared/execution-host/execution-host'
import {
  getFolderWorkspaceWorktree,
  projectGroupIdFromRepoId
} from '#shared/folder-workspaces/folder-workspace-worktree'
import { isThreadHomeRequestOrGroup } from '#shared/folder-workspaces/thread-home'
import { isThreadHomeWorktree } from '#shared/folder-workspaces/thread-home-worktree'
import { isRepoHiddenFromProjects } from '#shared/project/catalog/hidden-projects'
import { createHostScopedRepoOf } from '#shared/sidebar-list/feed/sidebar-feed-index'
import { getActiveSidebarWorkspaceId } from '#shared/workspace/identity/workspace-scope'
import { getWorktreeHostIdentity } from '#shared/worktree/host-qualified-identity'
import type { Worktree } from '#shared/worktree/types'
import {
  resolveActivityScopeRepoIds,
  threadMatchesActivityScope,
  type ActivityScopeFilter
} from '../../../activity/thread-list/activity-scope-filter'
import { useListedThreadHomes } from '../../worktree-list/listing/use-no-project-rows'
import type { SidebarThread } from '../thread-record'
import { useKeptWorkspace } from '../use-kept-workspace'
import type { UnifiedSidebarView } from '#shared/settings/unified-sidebar-view'
import { ARCHIVED_GROUP_KEY } from './unified-thread-rows'
import { threadAgentStatus, threadCornerMark, threadMark } from './thread-mark'
import { threadDoneAt, threadSortTime } from './thread-sort'
import { openThreadIndex, useUnifiedThreads, type UnifiedThreads } from './unified-threads-store'

const NO_PAIRED_DEVICES: ReadonlyMap<string, string> = new Map()

/** Every workspace a user could open from the list: git checkouts and folders, but no bot's Home, and
 *  no folder of threads without a project once nothing is open in it. */
function useOpenableWorkspaces(): readonly Worktree[] {
  const worktreesByRepo = useAppStoreFields(['worktreesByRepo'], selectWorktreesByRepo)
  const folderWorkspaces = useAppStoreFields(['folderWorkspaces'], selectFolderWorkspaces)
  const threadHomes = useListedThreadHomes()
  const bots = useBots()
  const botGroups = useBotGroups()
  return useMemo(
    () =>
      [
        ...Object.values(worktreesByRepo).flat(),
        ...[
          ...folderWorkspaces.filter(
            (folder) =>
              !isThreadHomeRequestOrGroup(folder.projectGroupId) &&
              !isHome(folder, bots) &&
              !isHome(folder, botGroups)
          ),
          ...threadHomes
        ].map((folder) => getFolderWorkspaceWorktree(folder))
      ].filter(
        (worktree) =>
          !worktree.isArchived &&
          !worktree.isBare &&
          !worktree.botOwner &&
          !worktree.orchestrationProvenance
      ),
    [worktreesByRepo, folderWorkspaces, threadHomes, bots, botGroups]
  )
}

// Estimated at the default sidebar width, with the state above or beside the title.
export function threadTitleWraps(thread: SidebarThread, above: boolean): boolean {
  return thread.paneTitle.length > (above ? 31 : 27)
}

// Mounted rows read live content separately. Only membership, ordering, grouping and height affect the list.
function createLayoutSelector(
  groupBy: UnifiedSidebarView['threadGroupBy'],
  hasFolds: boolean,
  above: boolean
) {
  type Layout = Pick<
    UnifiedThreads,
    'present' | 'layout' | 'threads' | 'closed' | 'terminals' | 'archived' | 'records'
  >
  let layout: Layout | undefined
  let last: UnifiedThreads | undefined
  const mark = (thread: SidebarThread) =>
    hasFolds ? threadCornerMark(thread) : Boolean(threadMark(thread))
  function changed(previous: Layout, state: UnifiedThreads): boolean {
    if (
      (groupBy !== 'none' &&
        (hasFolds
          ? previous.layout.corners !== state.layout.corners
          : previous.layout.marks !== state.layout.marks)) ||
      (groupBy !== 'pr-status' && previous.layout.statuses !== state.layout.statuses) ||
      previous.closed !== state.closed ||
      previous.terminals !== state.terminals ||
      previous.archived !== state.archived ||
      previous.threads.length !== state.threads.length
    ) {
      return true
    }
    if (previous.threads === state.threads && previous.records === state.records) {
      return false
    }
    if (previous.records !== state.records) {
      const before = threadDoneAt(previous.records)
      const after = threadDoneAt(state.records)
      // Closed history follows open panes and changes its array when its records change.
      for (const row of state.archived) {
        if (row.saved) {
          break
        }
        if (before(row) !== after(row)) {
          return true
        }
      }
    }
    const before = threadSortTime(groupBy, previous.records, previous.present)
    const after = threadSortTime(groupBy, state.records, state.present)
    const old = openThreadIndex(previous.threads)
    return state.threads.some((thread) => {
      const prior = old.get(thread.paneKey)
      if (
        prior === thread &&
        previous.records === state.records &&
        previous.present === state.present
      ) {
        return false
      }
      return (
        !prior ||
        prior.worktree !== thread.worktree ||
        prior.repo !== thread.repo ||
        threadTitleWraps(prior, above) !== threadTitleWraps(thread, above) ||
        before(prior) !== after(thread) ||
        (prior !== thread && groupBy !== 'none' && mark(prior) !== mark(thread)) ||
        (prior !== thread &&
          groupBy === 'agent-status' &&
          threadAgentStatus(prior) !== threadAgentStatus(thread))
      )
    })
  }
  return (state: UnifiedThreads) => {
    if (!layout || !last || (state !== last && changed(last, state))) {
      const { threads, closed, terminals, archived, records, present } = state
      layout = { threads, closed, terminals, archived, records, present, layout: state.layout }
    }
    last = state
    return layout
  }
}

/** What the thread list holds once the project and computer filters are applied. */
export function useListedThreads(
  groupBy: UnifiedSidebarView['threadGroupBy'],
  projectName: boolean
) {
  const folded = useAppStoreKey('collapsedGroups')
  const hasFolds = useMemo(() => {
    for (const key of folded) {
      if (key.startsWith('threads:') && key !== ARCHIVED_GROUP_KEY) {
        return true
      }
    }
    return false
  }, [folded])
  const above = projectName && groupBy !== 'repo'
  const selectLayout = useMemo(
    () => createLayoutSelector(groupBy, hasFolds, above),
    [groupBy, hasFolds, above]
  )
  const { threads, closed, terminals, archived, records, present } = useAppViewExternalStore(
    useUnifiedThreads.subscribe,
    () => selectLayout(useUnifiedThreads.getState())
  )
  const openable = useOpenableWorkspaces()
  const isKept = useKeptWorkspace()
  const repos = useAppStoreKey('repos')
  const repoMap = getIndexedRepoMap(repos)
  const projectGroups = useAppStoreKey('projectGroups')
  // The same project on two computers can be hidden on one of them.
  const repoOf = useMemo(() => createHostScopedRepoOf(repos, repoMap), [repos, repoMap])
  const hostIds = useAppStoreKey('visibleWorkspaceHostIds')
  const savedRepoIds = useAppStoreKey('filterRepoIds')
  const filterRepoIds = useMemo(
    () => resolveActivityScopeRepoIds(savedRepoIds, repoMap),
    [savedRepoIds, repoMap]
  )
  const activeId = useAppStoreFields(
    ['activeWorkspaceKey', 'activeWorktreeId'],
    ({ activeWorkspaceKey, activeWorktreeId }) =>
      getActiveSidebarWorkspaceId(activeWorkspaceKey, activeWorktreeId)
  )
  const activeHostId = useAppStoreKey('activeWorkspaceExecutionHostId')
  const shown = useMemo(() => {
    const scope: ActivityScopeFilter = {
      visibleHostIds: hostIds,
      filterRepoIds,
      // Every server row is stamped on arrival, so an unstamped one is this computer's.
      defaultHostId: LOCAL_EXECUTION_HOST_ID,
      hideWorkspacesFromOtherDevices: false,
      pairedDeviceIdsByEnvironment: NO_PAIRED_DEVICES,
      hideAutomationGeneratedWorkspaces: false,
      hideCliCreatedWorkspaces: false
    }
    return (thread: Pick<SidebarThread, 'worktree' | 'repo'>) =>
      isKept(thread) &&
      !isRepoHiddenFromProjects(thread.repo) &&
      threadMatchesActivityScope(thread, scope)
  }, [hostIds, filterRepoIds, isKept])
  const active = useMemo(
    () => [...threads, ...closed, ...terminals].filter(shown),
    [threads, closed, terminals, shown]
  )
  const shownArchived = useMemo(() => archived.filter(shown), [archived, shown])
  const activeWorkspaces = useShallow((items: Map<string, Worktree>) => items)(
    useMemo(
      () => new Map(active.map(({ worktree }) => [getWorktreeHostIdentity(worktree), worktree])),
      [active]
    )
  )
  const { workspaces, placeholders, homeHosts } = useMemo(() => {
    const workspaces = openable.filter((worktree) => {
      const repo = repoOf(worktree) ?? null
      return (
        (repo !== null || projectGroupIdFromRepoId(worktree.repoId) !== null) &&
        !activeWorkspaces.has(getWorktreeHostIdentity(worktree)) &&
        shown({ worktree, repo })
      )
    })
    // Project headings need one representative per repo and host. Reveal needs every workspace.
    const hosts = new Map<string, Set<string>>()
    const placeholders = workspaces.filter((worktree) => {
      const host = getWorktreeExecutionHostId(worktree, repoOf(worktree))
      const seen = hosts.get(worktree.repoId) ?? new Set<string>()
      if (seen.has(host)) {
        return false
      }
      seen.add(host)
      hosts.set(worktree.repoId, seen)
      return true
    })
    const homeHosts = new Set(
      workspaces
        .filter(isThreadHomeWorktree)
        .map((worktree) => getWorktreeExecutionHostId(worktree, undefined))
    )
    return { workspaces, placeholders, homeHosts }
  }, [openable, activeWorkspaces, shown, repoOf])
  const namesHomeHosts = useMemo(() => {
    const hosts = new Set(homeHosts)
    for (const rows of [active, shownArchived]) {
      for (const { worktree } of rows) {
        if (isThreadHomeWorktree(worktree)) {
          hosts.add(getWorktreeExecutionHostId(worktree, undefined))
        }
      }
    }
    return hosts.size > 1
  }, [homeHosts, active, shownArchived])
  const currentWorkspace = useMemo(
    () =>
      workspaces.find(
        (worktree) =>
          worktree.id === activeId &&
          (activeHostId === null ||
            getWorktreeExecutionHostId(worktree, repoOf(worktree)) === activeHostId)
      ),
    [workspaces, activeId, activeHostId, repoOf]
  )
  const listedWorkspaces = useMemo(
    () =>
      currentWorkspace && !placeholders.includes(currentWorkspace)
        ? [...placeholders, currentWorkspace]
        : placeholders,
    [placeholders, currentWorkspace]
  )
  const visibleWorktrees = useMemo(
    () => [...activeWorkspaces.values(), ...workspaces],
    [activeWorkspaces, workspaces]
  )
  return {
    folded,
    present,
    records,
    active,
    archived: shownArchived,
    workspaces: listedWorkspaces,
    namesHomeHosts,
    visibleWorktrees,
    currentWorkspace,
    activeId,
    activeHostId,
    /** The computers picked in View options; null shows all. */
    hostIds,
    projectFilter: filterRepoIds.length > 0,
    repos,
    projectGroups,
    repoMap,
    repoOf
  }
}
