import { useAppViewExternalStore } from '@/store/retained-views/app-state-view'
import { useCallback, useMemo } from 'react'
import { useShallow } from '@/store/shallow'
import { useBotHiddenWorktreeIdentities } from '@/components/bots/workspaces/use-bot-listed-worktree-identities'
import { useBots } from '@/lib/bot-catalog'
import { useBotGroups } from '@/lib/bot-group-list'
import { useRelayedWslCopies } from '@/runtime/hosts/relayed-wsl-hosts/relayed-wsl-copies-in-use'
import { useAppStoreEntry, useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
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
import { useTranslate } from '@/i18n/use-translate'
import { isThreadHomeWorktree } from '#shared/folder-workspaces/thread-home-worktree'
import {
  indexHiddenProjects,
  isRepoHiddenFromProjects,
  withoutHiddenFilterRepoIds
} from '#shared/project/catalog/hidden-projects'
import {
  directCopyIdentity,
  withoutRelayedWslCopies
} from '#shared/remote-runtime/relay/relayed-wsl-listed-copies'
import { createHostScopedRepoOf } from '#shared/sidebar-list/feed/sidebar-feed-index'
import { filterReposForVisibleHosts } from '#shared/sidebar-list/hosts/host-filtering'
import { getActiveSidebarWorkspaceId } from '#shared/workspace/identity/workspace-scope'
import { getWorktreeHostIdentity } from '#shared/worktree/host-qualified-identity'
import type { Worktree } from '#shared/worktree/types'
import type { Repo } from '#shared/repository/repo-types'
import {
  resolveActivityScopeRepoIds,
  threadMatchesActivityScope,
  type ActivityScopeFilter
} from '../../../activity/thread-list/activity-scope-filter'
import { useSidebarProjectOrder } from '../../worktree-list/drag/sidebar-project-order'
import { useEmptyProjectPlaceholderRepos } from '../../worktree-list/listing/use-empty-project-placeholders'
import { isSharedThreadHome } from '../../worktree-list/listing/no-project-rows'
import { useListedThreadHomes } from '../../worktree-list/listing/use-no-project-rows'
import { useIsListedInSpace, useReposHiddenOutsideSpace } from '@/lib/spaces/space-scope'
import type { SidebarThread } from '../thread-record'
import { useKeptWorkspace } from '../use-kept-workspace'
import { useListedOpenThreads } from '../use-used-chats'
import type { UnifiedSidebarView } from '#shared/settings/unified-sidebar-view'
import { createAwakeSelector, createSnoozeScope } from '../snooze/closed-snoozes'
import { isSectionKey } from './unified-thread-rows'
import { threadAgentStatus, threadCornerMark, threadMark } from './thread-mark'
import { threadDoneAt, threadSortTime } from './thread-sort'
import { createPlainThreadHomesSelector } from './plain-thread-homes'
import { useOfflineWslPlaces, useUnlistedOfflineWorkspaces } from './use-offline-wsl-places'
import {
  changedClosedRecords,
  inWorkspaceOf,
  openThreadIndex,
  useUnifiedThreads,
  type UnifiedThreads
} from './unified-threads-store'

const NO_PAIRED_DEVICES: ReadonlyMap<string, string> = new Map()

/** Every workspace a user could open from the list: git checkouts and folders, but no bot's Home, and
 *  no folder of threads without a project once nothing is open in it. */
function useOpenableWorkspaces(): readonly Worktree[] {
  const worktreesByRepo = useAppStoreFields(['worktreesByRepo'], selectWorktreesByRepo)
  const folderWorkspaces = useAppStoreFields(['folderWorkspaces'], selectFolderWorkspaces)
  const threadHomes = useListedThreadHomes()
  const bots = useBots()
  const botGroups = useBotGroups()
  const hiddenFromProjects = useBotHiddenWorktreeIdentities()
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
          !hiddenFromProjects.has(getWorktreeHostIdentity(worktree)) &&
          !worktree.orchestrationProvenance
      ),
    [worktreesByRepo, folderWorkspaces, threadHomes, bots, botGroups, hiddenFromProjects]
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
    | 'present'
    | 'layout'
    | 'threads'
    | 'closed'
    | 'terminals'
    | 'closedSnoozes'
    | 'snoozed'
    | 'archived'
    | 'records'
  >
  const selectAwake = createAwakeSelector()
  let layout: (Layout & { awake: readonly SidebarThread[] }) | undefined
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
      previous.closedSnoozes !== state.closedSnoozes ||
      previous.snoozed !== state.snoozed ||
      previous.archived !== state.archived ||
      previous.threads.length !== state.threads.length
    ) {
      return true
    }
    const sameRecords = previous.records === state.records
    if (previous.threads === state.threads) {
      if (sameRecords) {
        return false
      }
      const changes = changedClosedRecords(previous.records, state.records)
      if (changes && previous.present === state.present) {
        return changes.some((row) => {
          const before = previous.records.get(`history:${row.key}`)
          return groupBy === 'none'
            ? before?.reopenedAt !== row.reopenedAt
            : before?.wokeAt !== row.wokeAt
        })
      }
    }
    if (!sameRecords) {
      // A batch may wake both open and closed threads, bypassing the closed-only delta.
      if (previous.records.closedRecords?.choices !== state.records.closedRecords?.choices) {
        return true
      }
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
      if (prior === thread && sameRecords && previous.present === state.present) {
        return false
      }
      return (
        !prior ||
        prior.worktree !== thread.worktree ||
        prior.repo !== thread.repo ||
        prior.untitledChat !== thread.untitledChat ||
        (thread.untitledChat &&
          previous.records.get(thread.paneKey) !== state.records.get(thread.paneKey)) ||
        threadTitleWraps(prior, above) !== threadTitleWraps(thread, above) ||
        before(prior) !== after(thread) ||
        (groupBy !== 'none' &&
          !sameRecords &&
          (previous.records.hasWoke !== false || state.records.hasWoke !== false) &&
          previous.records.get(prior.paneKey)?.wokeAt !==
            state.records.get(thread.paneKey)?.wokeAt) ||
        (prior !== thread && groupBy !== 'none' && mark(prior) !== mark(thread)) ||
        (prior !== thread &&
          groupBy === 'agent-status' &&
          threadAgentStatus(prior) !== threadAgentStatus(thread))
      )
    })
  }
  return (state: UnifiedThreads) => {
    if (!layout || !last || (state !== last && changed(last, state))) {
      const { threads, closed, terminals, closedSnoozes, snoozed, archived, records, present } =
        state
      layout = {
        awake: selectAwake(state),
        threads,
        closed,
        terminals,
        closedSnoozes,
        snoozed,
        archived,
        records,
        present,
        layout: state.layout
      }
    }
    last = state
    return layout
  }
}

/** What the thread list holds once the project and computer filters are applied. */
// oxlint-disable-next-line max-lines-per-function -- one derivation from saved threads to listed rows.
export function useListedThreads(
  groupBy: UnifiedSidebarView['threadGroupBy'],
  projectName: boolean
) {
  const folded = useAppStoreKey('collapsedGroups')
  const hasFolds = useMemo(() => {
    for (const key of folded) {
      if (key.startsWith('threads:') && !isSectionKey(key)) {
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
  const {
    threads: open,
    awake,
    terminals,
    closedSnoozes,
    snoozed,
    archived,
    records,
    present: presentLatest
  } = useAppViewExternalStore(useUnifiedThreads.subscribe, () =>
    selectLayout(useUnifiedThreads.getState())
  )
  const openable = useOpenableWorkspaces()
  const isKept = useKeptWorkspace()
  const { repos, repoMap, projectGroups, preview } = useSidebarProjectOrder()
  // The same project on two computers can be hidden on one of them.
  const repoOf = useMemo(() => createHostScopedRepoOf(repos, repoMap), [repos, repoMap])
  const hostIds = useAppStoreKey('visibleWorkspaceHostIds')
  const savedRepoIds = useAppStoreKey('filterRepoIds')
  const scoped = useReposHiddenOutsideSpace(repos)
  const isListedInSpace = useIsListedInSpace()
  const filterRepoIds = useMemo(
    () =>
      withoutHiddenFilterRepoIds(
        resolveActivityScopeRepoIds(savedRepoIds, repoMap),
        indexHiddenProjects(scoped, LOCAL_EXECUTION_HOST_ID)
      ),
    [savedRepoIds, repoMap, scoped]
  )
  const activeId = useAppStoreFields(
    ['activeWorkspaceKey', 'activeWorktreeId'],
    ({ activeWorkspaceKey, activeWorktreeId }) =>
      getActiveSidebarWorkspaceId(activeWorkspaceKey, activeWorktreeId)
  )
  const activeHostId = useAppStoreKey('activeWorkspaceExecutionHostId')
  const threads = useListedOpenThreads(open, records, activeId)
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
      isListedInSpace(thread) &&
      isKept(thread) &&
      !isRepoHiddenFromProjects(thread.repo) &&
      threadMatchesActivityScope(thread, scope)
  }, [hostIds, filterRepoIds, isKept, isListedInSpace])
  const copies = useRelayedWslCopies()
  const openWorkspaces = useMemo(
    () =>
      withoutRelayedWslCopies(
        openable.filter((worktree) => {
          const repo = repoOf(worktree) ?? null
          return (
            (repo !== null || projectGroupIdFromRepoId(worktree.repoId) !== null) &&
            shown({ worktree, repo })
          )
        }),
        getWorktreeHostIdentity,
        copies
      ),
    [openable, shown, repoOf, copies]
  )
  const openByIdentity = useMemo(
    () =>
      copies &&
      new Map<string, Worktree>(
        openWorkspaces.map((worktree) => [getWorktreeHostIdentity(worktree), worktree])
      ),
    [copies, openWorkspaces]
  )
  // Tabs of a server paired both ways name whichever route spoke last; the list keeps to the direct one.
  const placed = useCallback(
    (thread: SidebarThread): SidebarThread => {
      const identity =
        copies && directCopyIdentity(getWorktreeHostIdentity(thread.worktree), copies)
      const worktree = identity ? openByIdentity?.get(identity) : undefined
      return worktree ? inWorkspaceOf(thread, { worktree, repo: repoOf(worktree) ?? null }) : thread
    },
    [copies, openByIdentity, repoOf]
  )
  const present = useCallback(
    (thread: SidebarThread) => inWorkspaceOf(presentLatest(thread), thread),
    [presentLatest]
  )
  const active = useMemo(() => {
    const active: SidebarThread[] = []
    const add = (row: SidebarThread) => {
      const thread = placed(row)
      if (shown(thread)) {
        active.push(thread)
      }
    }
    threads.forEach(add)
    awake.forEach(add)
    terminals.forEach(add)
    return active
  }, [threads, awake, terminals, placed, shown])
  const shownArchived = useMemo(() => archived.map(placed).filter(shown), [archived, placed, shown])
  const scopeSnoozes = useMemo(() => createSnoozeScope(placed, shown), [placed, shown])
  const shownSnoozed = useMemo(
    () => scopeSnoozes(closedSnoozes, snoozed),
    [scopeSnoozes, closedSnoozes, snoozed]
  )
  const activeWorkspaces = useShallow((items: Map<string, Worktree>) => items)(
    useMemo(
      () => new Map(active.map(({ worktree }) => [getWorktreeHostIdentity(worktree), worktree])),
      [active]
    )
  )
  const { workspaces, placeholders, homeHosts } = useMemo(() => {
    const workspaces = openWorkspaces.filter(
      (worktree) => !activeWorkspaces.has(getWorktreeHostIdentity(worktree))
    )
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
  }, [openWorkspaces, activeWorkspaces, repoOf])
  const namesHomeHosts = useMemo(() => {
    const hosts = new Set(homeHosts)
    if (shownSnoozed.summary.multiple) {
      return true
    }
    if (shownSnoozed.summary.home !== undefined) {
      hosts.add(shownSnoozed.summary.home)
    }
    for (const rows of [active, shownSnoozed.visible, shownArchived]) {
      for (const { worktree } of rows) {
        if (isThreadHomeWorktree(worktree)) {
          hosts.add(getWorktreeExecutionHostId(worktree, undefined))
        }
      }
    }
    return hosts.size > 1
  }, [homeHosts, active, shownSnoozed, shownArchived])
  // Snoozed and Done already stand for the threads they hold.
  const setAside = useMemo(
    () =>
      new Set(
        [...shownSnoozed.visible, ...shownArchived].flatMap(({ worktree, saved }) =>
          // A closed thread has no tab left; what is still open there is something else.
          !saved && isThreadHomeWorktree(worktree) ? [getWorktreeHostIdentity(worktree)] : []
        )
      ),
    [shownSnoozed, shownArchived]
  )
  const selectPlainHomes = useMemo(() => {
    const homes = workspaces
      .filter(
        (worktree) =>
          isThreadHomeWorktree(worktree) && !setAside.has(getWorktreeHostIdentity(worktree))
      )
      .toSorted((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0))
    return createPlainThreadHomesSelector(homes)
  }, [workspaces, setAside])
  const plainHomes = useAppStoreFields(
    ['folderWorkspaces', 'unifiedTabsByWorktree', 'tabsByWorktree'],
    useShallow(selectPlainHomes)
  )
  const t = useTranslate()
  const noProject = t('startPage.noProject', 'No project')
  const hasTabs = useAppStoreEntry('unifiedTabsByWorktree', activeId, (tabs) => !!tabs?.length)
  const currentWorkspace = useMemo(
    () =>
      workspaces.find(
        (worktree) =>
          worktree.id === activeId &&
          // Only its tabs may list the shared folder.
          (hasTabs || !isSharedThreadHome(worktree, noProject)) &&
          (activeHostId === null ||
            getWorktreeExecutionHostId(worktree, repoOf(worktree)) === activeHostId)
      ),
    [workspaces, hasTabs, activeId, activeHostId, repoOf, noProject]
  )
  // A thread without a project has no heading to find it under, so its open tabs keep it listed.
  const offlinePlaces = useOfflineWslPlaces(repos, projectGroups, openWorkspaces)
  const { offlineWorkspaces, offlineCopies } = useUnlistedOfflineWorkspaces({
    places: offlinePlaces,
    groupBy,
    workspaces: openWorkspaces,
    repoOf,
    active: activeWorkspaces,
    current: currentWorkspace
  })
  const shownWorkspaces = useMemo(
    () =>
      new Set([
        ...plainHomes,
        ...offlineWorkspaces,
        ...(currentWorkspace ? [currentWorkspace] : [])
      ]),
    [plainHomes, offlineWorkspaces, currentWorkspace]
  )
  const listedWorkspaces = useMemo(
    () => [
      ...new Set([
        ...placeholders.filter((worktree) => !isThreadHomeWorktree(worktree)),
        ...offlineCopies,
        ...shownWorkspaces
      ])
    ],
    [placeholders, offlineCopies, shownWorkspaces]
  )
  const visibleWorktrees = useMemo(
    () => [...activeWorkspaces.values(), ...workspaces],
    [activeWorkspaces, workspaces]
  )
  const visibleRepos = useMemo(
    () => filterReposForVisibleHosts(scoped, hostIds && new Set(hostIds), LOCAL_EXECUTION_HOST_ID),
    [scoped, hostIds]
  )
  const emptyRepoIds = useShallow(
    (emptyRepos: ReadonlyMap<string, Repo>) => new Set(emptyRepos.keys())
  )(
    useEmptyProjectPlaceholderRepos({
      groupBy: groupBy === 'repo' ? 'repo' : 'none',
      repos,
      visibleRepos,
      visibleWorktrees,
      filterRepoIds,
      sweepsSleepingMainWorktrees: false,
      hideDefaultBranchWorkspace: false,
      repoOf,
      defaultHostId: LOCAL_EXECUTION_HOST_ID
    })
  )
  return {
    folded,
    present,
    records,
    active,
    snoozed: shownSnoozed,
    archived: shownArchived,
    workspaces: listedWorkspaces,
    shownWorkspaces,
    offlinePlaces,
    offlineCopies,
    namesHomeHosts,
    visibleWorktrees,
    emptyRepoIds,
    currentWorkspace,
    activeId,
    activeHostId,
    /** The computers picked in View options; null shows all. */
    hostIds,
    projectFilter: filterRepoIds.length > 0,
    repos,
    projectGroups,
    repoMap,
    previewProjectOrder: preview,
    repoOf
  }
}
