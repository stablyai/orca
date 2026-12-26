import { useMemo } from 'react'
import { useBots } from '@/lib/bot-catalog'
import { useBotGroups } from '@/lib/bot-group-list'
import { useRepoMap } from '@/store/repos/use-repository-catalog'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import {
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import { isHome } from '../../../../../../shared/bots/workspaces/bot-homes'
import {
  getWorktreeExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../../../../shared/execution-host/execution-host'
import {
  getFolderWorkspaceWorktree,
  projectGroupIdFromRepoId
} from '../../../../../../shared/folder-workspaces/folder-workspace-worktree'
import { isThreadHomeRequestOrGroup } from '../../../../../../shared/folder-workspaces/thread-home'
import { isThreadHomeWorktree } from '../../../../../../shared/folder-workspaces/thread-home-worktree'
import { isRepoHiddenFromProjects } from '../../../../../../shared/project/catalog/hidden-projects'
import { createHostScopedRepoOf } from '../../../../../../shared/sidebar-list/feed/sidebar-feed-index'
import { getActiveSidebarWorkspaceId } from '../../../../../../shared/workspace/identity/workspace-scope'
import { getWorktreeHostIdentity } from '../../../../../../shared/worktree/host-qualified-identity'
import type { Worktree } from '../../../../../../shared/worktree/types'
import {
  resolveActivityScopeRepoIds,
  threadMatchesActivityScope,
  type ActivityScopeFilter
} from '../../../activity/thread-list/activity-scope-filter'
import { useListedDrafts } from '../../worktree-list/listing/use-listed-drafts'
import { useListedThreadHomes } from '../../worktree-list/listing/use-no-project-rows'
import type { SidebarThread } from '../thread-record'
import { useUnifiedThreads } from './unified-threads-store'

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

/** What the thread list holds once the project and computer filters are applied. */
export function useListedThreads() {
  const threads = useUnifiedThreads((state) => state.threads)
  const closed = useUnifiedThreads((state) => state.closed)
  const terminals = useUnifiedThreads((state) => state.terminals)
  const archived = useUnifiedThreads((state) => state.archived)
  const drafts = useListedDrafts()
  const openable = useOpenableWorkspaces()
  const repos = useAppStoreKey('repos')
  const repoMap = useRepoMap()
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
  const listed = useMemo(() => {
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
    const shown = (thread: Pick<SidebarThread, 'worktree' | 'repo'>) =>
      !isRepoHiddenFromProjects(thread.repo) && threadMatchesActivityScope(thread, scope)
    const active = [...threads, ...closed, ...terminals].filter(shown)
    const shownArchived = archived.filter(shown)
    const occupied = new Set(active.map((thread) => getWorktreeHostIdentity(thread.worktree)))
    const workspaces = openable.filter((worktree) => {
      const repo = repoOf(worktree) ?? null
      return (
        (repo !== null || projectGroupIdFromRepoId(worktree.repoId) !== null) &&
        !occupied.has(getWorktreeHostIdentity(worktree)) &&
        shown({ worktree, repo })
      )
    })
    const homeHosts = new Set(
      [...[...active, ...shownArchived].map((thread) => thread.worktree), ...workspaces]
        .filter(isThreadHomeWorktree)
        .map((worktree) => getWorktreeExecutionHostId(worktree, undefined))
    )
    return {
      active,
      archived: shownArchived,
      workspaces,
      /** Rows without a project come from more than one computer. */
      namesHomeHosts: homeHosts.size > 1
    }
  }, [threads, closed, terminals, archived, openable, hostIds, filterRepoIds, repoOf])
  const currentWorkspace = listed.workspaces.find(
    (worktree) =>
      worktree.id === activeId &&
      (activeHostId === null ||
        getWorktreeExecutionHostId(worktree, repoOf(worktree)) === activeHostId)
  )
  return {
    ...listed,
    drafts,
    currentWorkspace,
    activeId,
    activeHostId,
    /** The computers picked in View options; null shows all. */
    hostIds,
    projectFilter: filterRepoIds.length > 0,
    repoMap,
    repoOf
  }
}
