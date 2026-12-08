import { useCallback, useEffect, useMemo, useSyncExternalStore } from 'react'
import { useAppStore } from '@/store'
import { useAgentPresentation } from '@/components/sidebar/workspace-card/activity/useWorktreeAgentRows'
import { useVisibleSidebarWorktrees } from '@/components/sidebar/worktree-list/listing/use-visible-worktrees'
import { useSidebarHostVisibleScope } from '@/components/sidebar/worktree-list/listing/use-host-visible-scope'
import { selectSidebarFilterState } from '@/components/sidebar/worktree-list/controls/sidebar-filter-actions'
import { useRepoMap } from '@/store/repos/use-repository-catalog'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'
import { getSidebarVisibilityContext } from '@/components/sidebar/worktree-list/listing/visible-worktree-options-from-state'
import { getSidebarPlacement } from '../../../../shared/sidebar-list/sidebar-placement'
import { useWorktreeMap } from '@/store/slices/worktrees/listing/use-worktree-catalog'
import { selectSidebarLineageParentIdentities } from '@/store/slices/worktrees/metadata/cross-store-lineage-parents'
import { useAppStoreWithHostStatuses } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { useAgentSendTargetWorktreeId } from '@/components/sidebar/worktree-list/listing/use-agent-send-target'
import {
  createSidebarUnreadCountSelector,
  indexChatWorkspaces,
  readSidebarMembership,
  subscribeSidebarMembership
} from './sidebar-unread-chat-scope'

const NO_ORDER: string[] = []
const CLEARED: ReadonlyMap<string, string> = new Map()
type Chats = ReadonlyMap<string, string>

function setBadge(count: number): void {
  void window.api.app.setUnreadTaskbarBadgeCount(count).catch(() => {
    // A closing window can lose its IPC channel before React unmounts.
  })
}

function Badge({ count }: { count: number }): null {
  useEffect(() => {
    setBadge(count)
  }, [count])
  return null
}

function ScopedBadge({
  chats,
  rows
}: {
  chats: Chats
  rows: ReturnType<typeof indexChatWorkspaces>
}) {
  const selectCount = useMemo(() => createSidebarUnreadCountSelector(chats, rows), [chats, rows])
  const count = useAppStore(selectCount)
  return <Badge count={count} />
}

function UnmountedSidebarBadge({ chats }: { chats: Chats }) {
  const lineageById = useAppStore((s) => s.worktreeLineageById)
  const lineageParentIdentities = useAppStoreWithHostStatuses(selectSidebarLineageParentIdentities)
  const worktreeMap = useWorktreeMap()
  const sortBy = useAppStore((s) => s.sortBy)
  const agentSendTargetWorktreeId = useAgentSendTargetWorktreeId()
  const filterState = useAppStore(selectSidebarFilterState)
  const repoMap = useRepoMap()
  const settings = useAppStore((s) => s.settings)
  const repos = useAppStore((s) => s.repos)
  const { defaultHostId, hiddenProjects } = useMemo(
    () => getSidebarVisibilityContext(settings, repos),
    [settings, repos]
  )
  const projectGroups = useAppStore((s) => s.projectGroups)
  const folderWorkspaces = useAppStore(selectFolderWorkspaces)
  const { visibleWorktrees, pairedDeviceIdsByEnvironment, botListedWorktreeIdentities } =
    useVisibleSidebarWorktrees({
      filterState,
      sortBy,
      sortedIds: NO_ORDER,
      repoMap,
      worktreeLineageById: lineageById,
      defaultHostId,
      agentSendTargetWorktreeId
    })
  const scope = useSidebarHostVisibleScope({
    filterState,
    defaultHostId,
    repos,
    projectGroups,
    folderWorkspaces,
    pairedDeviceIdsByEnvironment,
    botListedWorktreeIdentities
  })
  const rows = useMemo(
    () =>
      indexChatWorkspaces(
        getSidebarPlacement({
          worktrees: visibleWorktrees.filter((row) => repoMap.has(row.repoId)),
          projectGroups: scope.visibleProjectGroupsForRows,
          folderWorkspaces: scope.visibleFolderWorkspacesForRows,
          hiddenProjects,
          nestLineage: true,
          lineageById,
          worktreeMap,
          filterRepoIds: filterState.filterRepoIds,
          lineageParentIdentities
        }).placedRows
      ),
    [
      visibleWorktrees,
      repoMap,
      scope.visibleProjectGroupsForRows,
      scope.visibleFolderWorkspacesForRows,
      hiddenProjects,
      lineageById,
      worktreeMap,
      filterState.filterRepoIds,
      lineageParentIdentities
    ]
  )
  return <ScopedBadge chats={chats} rows={rows} />
}

export function UnreadTaskbarBadgeSync() {
  const enabled = useAppStore(
    (s) =>
      s.settings != null &&
      s.settings.notifications.taskbarUnreadBadge !== false &&
      s.persistedUIReady
  )
  const chats = useAgentPresentation(
    'unread-chats',
    useCallback((p) => (enabled ? p.unreadChats() : CLEARED), [enabled]),
    enabled
  )
  const membership = useSyncExternalStore(subscribeSidebarMembership, readSidebarMembership)
  const rows = useMemo(
    () => membership && indexChatWorkspaces(Array.from(membership.values(), ({ row }) => row)),
    [membership]
  )
  useEffect(() => () => setBadge(0), [])
  if (!chats.size) {
    return <Badge count={0} />
  }
  return rows ? <ScopedBadge chats={chats} rows={rows} /> : <UnmountedSidebarBadge chats={chats} />
}
