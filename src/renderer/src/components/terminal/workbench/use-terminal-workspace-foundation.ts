import { useMemo, useRef } from 'react'
import { MountedTerminalWorktrees } from '../workspace-mounting/split-group-mount'
import { parseWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import type { TerminalTab } from '../../../../../shared/workspace-layout/terminal-tab-types'
import { useAppStore } from '../../../store/index'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import { useWorktreeMap } from '../../../store/slices/worktrees/listing/use-worktree-catalog'
import { getResolvedExecutionHostIdForWorktree } from '@/lib/workspace/ownership/resolved-worktree-execution-host'
import { resolveVisibleWorkspaceIds } from '@/lib/workspace/grid-view/workspace-grid-view-membership'
import type { WorktreeTabBucketProjection } from '@/lib/workspace/tabs/worktree-tab-bucket-projection'
import { projectWorkspaceSurfaces } from '../workspace-mounting/workspace-surface-projection'
import {
  parseGridViewFolderHostsKey,
  selectGridViewFolderHostsKey,
  useRememberGridViewMemberHost
} from '../workspace-mounting/grid-view-folder-surface-hosts'
import {
  parseWslMovedSurfacesKey,
  selectWslMovedSurfacesKey
} from '@/store/repos/wsl-moved-projects'
import { useReusedArrayIdentity } from '../../sidebar/worktree-list/listing/use-reused-array-identity'
import { usePairedRuntimeParkingEnvironmentIds } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { createTerminalWorktreeTopologyProjection } from '../../terminal-pane/parking/retention/terminal-hidden-worktree-retention'
import { isMainTerminalSideEffectAuthorityForPty } from '../../terminal-pane/pty-transport/output/terminal-side-effect-facts-handler'
import {
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import { getIndexedWorktreeMap } from '@/store/slices/worktrees/listing/worktree-catalog-index'
import { selectKnownWorktreeById } from '@/store/workspaces/selection/known-worktree-selection'
import { isFloatingWorkspaceId } from '../../../../../shared/workspace/identity/floating-workspace-worktree'
import type { AppState } from '../../../store/types'
import {
  GRID_VIEW_CATALOG_FIELDS,
  type GridViewCatalogState
} from '@/store/slices/workspace-grid-view/workspace-grid-view'

type UnlistedWorkspaceSurface = { id: string; path: string }

/**
 * Activation admits detected rows the sidebar hides; without a surface such a workspace renders blank.
 * While the grid view is up its members count too, so moving focus between cells keeps every cell.
 */
function selectUnlistedSurfacesKey(
  state: GridViewCatalogState &
    Pick<
      AppState,
      'activeWorktreeId' | 'activeWorkspaceExecutionHostId' | 'workspaceGridViewMemberIds'
    >
): string {
  const activeId = state.activeWorktreeId
  if (!activeId) {
    return ''
  }
  const candidateIds = state.workspaceGridViewMemberIds.includes(activeId)
    ? state.workspaceGridViewMemberIds
    : [activeId]
  const listed = getIndexedWorktreeMap(selectWorktreesByRepo(state))
  const surfaces: UnlistedWorkspaceSurface[] = []
  for (const id of candidateIds) {
    if (listed.has(id) || isFloatingWorkspaceId(id) || parseWorkspaceKey(id)?.type === 'folder') {
      continue
    }
    const path = selectKnownWorktreeById(state, id)?.path
    if (path) {
      surfaces.push({ id, path })
    }
  }
  return surfaces.length > 0 ? JSON.stringify(surfaces) : ''
}

export function useTerminalWorkspaceFoundation() {
  const terminalTopologyProjectionRef = useRef<WorktreeTabBucketProjection<
    TerminalTab,
    TerminalTab
  > | null>(null)
  terminalTopologyProjectionRef.current ??= createTerminalWorktreeTopologyProjection()
  const mountedWorktreeIdsRef = useRef<Set<string>>(new MountedTerminalWorktrees())
  const measurableBackgroundWorktreeIdsRef = useRef(new Set<string>())
  const terminalWorktreeHiddenSinceRef = useRef(new Map<string, number>())
  const measuringTerminalWorktreeIdsRef = useRef(new Set<string>())
  const terminalWorktreeParkCooldownUntilRef = useRef(new Map<string, number>())
  const terminalWorktreeParkingTimersRef = useRef(new Map<string, number>())
  const worktreesById = useWorktreeMap()
  const folderWorkspaces = useAppStore((state) => selectFolderWorkspaces(state))
  const activeWorktreeId = useAppStoreKey('activeWorktreeId')
  const renderedActiveWorktreeId = activeWorktreeId
  const activeWorktreeDeferralHostId = useAppStore((state) =>
    getResolvedExecutionHostIdForWorktree(state, renderedActiveWorktreeId)
  )
  // Only folder collision resolution needs host state; git ownership changes must not rebuild the mount projection.
  const activeFolderSurfaceHostId =
    parseWorkspaceKey(renderedActiveWorktreeId ?? '')?.type === 'folder'
      ? activeWorktreeDeferralHostId
      : null
  // Without a resolved host, active workspace cannot affect projection; omit it to avoid rebuilding every surface on switches.
  const activeFolderSurfaceId = activeFolderSurfaceHostId ? renderedActiveWorktreeId : null
  const wslMovedSurfacesKey = useAppStore(selectWslMovedSurfacesKey)
  // Empty while only listed workspaces are shown, so ordinary switches keep the projection.
  const unlistedSurfacesKey = useAppStoreFields(
    [
      ...GRID_VIEW_CATALOG_FIELDS,
      'activeWorktreeId',
      'activeWorkspaceExecutionHostId',
      'workspaceGridViewMemberIds'
    ],
    selectUnlistedSurfacesKey
  )
  // Grid view folder members keep their own host instead of falling back to another's path.
  const gridViewFolderHostsKey = useAppStoreFields(
    ['activeWorktreeId', 'workspaceGridViewMemberIds', 'workspaceGridViewHostIdById'],
    selectGridViewFolderHostsKey
  )
  const workspaceSurfaces = useMemo(() => {
    const surfaces = projectWorkspaceSurfaces({
      worktreesById,
      folderWorkspaces,
      activeWorkspaceId: activeFolderSurfaceId,
      activeWorkspaceResolvedHostId: activeFolderSurfaceHostId,
      gridViewFolderHostIdById: parseGridViewFolderHostsKey(gridViewFolderHostsKey)
    })
    // WSL-moved chats and hidden shown worktrees mount beside the catalog, which lists neither.
    const unlisted = parseWslMovedSurfacesKey(wslMovedSurfacesKey)
    const shownUnlisted: UnlistedWorkspaceSurface[] = unlistedSurfacesKey
      ? JSON.parse(unlistedSurfacesKey)
      : []
    for (const surface of shownUnlisted) {
      if (!unlisted.some((entry) => entry.id === surface.id)) {
        unlisted.push(surface)
      }
    }
    return unlisted.length > 0 ? [...surfaces, ...unlisted] : surfaces
  }, [
    worktreesById,
    folderWorkspaces,
    activeFolderSurfaceId,
    activeFolderSurfaceHostId,
    wslMovedSurfacesKey,
    unlistedSurfacesKey,
    gridViewFolderHostsKey
  ])
  // Reuse equal ID arrays across worktree row replacements to avoid restarting mount/park effects and rebuilding their Sets.
  const workspaceSurfaceIds = useReusedArrayIdentity(
    useMemo(() => workspaceSurfaces.map((workspace) => workspace.id), [workspaceSurfaces])
  )
  const workspaceSurfaceIdSet = useMemo<ReadonlySet<string>>(
    () => new Set(workspaceSurfaceIds),
    [workspaceSurfaceIds]
  )
  const workspaceGridViewMemberIds = useAppStoreKey('workspaceGridViewMemberIds')
  useRememberGridViewMemberHost(
    renderedActiveWorktreeId,
    activeWorktreeDeferralHostId,
    workspaceGridViewMemberIds
  )
  // Why separate from renderedActiveWorktreeId: grid view members are on screen together, but only
  // the active one owns keyboard focus and global shortcuts.
  const visibleWorkspaceIds = useReusedArrayIdentity(
    useMemo(
      () =>
        resolveVisibleWorkspaceIds({
          gridViewMemberIds: workspaceGridViewMemberIds,
          activeWorkspaceId: renderedActiveWorktreeId,
          mountableWorkspaceIds: workspaceSurfaceIdSet
        }),
      [workspaceGridViewMemberIds, renderedActiveWorktreeId, workspaceSurfaceIdSet]
    )
  )
  const activeView = useAppStoreKey('activeView')
  // Root subscriptions track mount/parking transitions; LiveTerminalTabBar alone consumes title-only updates.
  const tabsByWorktree = useAppStoreKey('tabsByWorktree', (tabsByWorktree) =>
    terminalTopologyProjectionRef.current!.project(tabsByWorktree)
  )
  const pendingStartupByTabId = useAppStoreKey('pendingStartupByTabId')
  const terminalParkingEnabled = useAppStoreKey(
    'settings',
    (settings) => settings?.terminalHiddenViewParking !== false
  )
  const terminalSshParkingEnabled = useAppStoreKey(
    'settings',
    (settings) => settings?.terminalSshViewParking !== false
  )
  const pairedRuntimeParkingEnvironmentIds = usePairedRuntimeParkingEnvironmentIds()
  const terminalRetentionBudgetEnabled = useAppStoreKey(
    'settings',
    (settings) => settings?.terminalHiddenWorktreeRetentionBudget !== false
  )
  const terminalTitleSnapshotAuthorityEnabled = useAppStoreKey('settings', (fieldValue) =>
    isMainTerminalSideEffectAuthorityForPty({
      settings: fieldValue,
      runtimeEnvironmentId: null
    })
  )

  return {
    mountedWorktreeIdsRef,
    measurableBackgroundWorktreeIdsRef,
    terminalWorktreeHiddenSinceRef,
    measuringTerminalWorktreeIdsRef,
    terminalWorktreeParkCooldownUntilRef,
    terminalWorktreeParkingTimersRef,
    folderWorkspaces,
    workspaceSurfaces,
    workspaceSurfaceIds,
    workspaceSurfaceIdSet,
    activeWorktreeId,
    renderedActiveWorktreeId,
    visibleWorkspaceIds,
    activeWorktreeDeferralHostId,
    activeView,
    tabsByWorktree,
    pendingStartupByTabId,
    terminalParkingEnabled,
    terminalSshParkingEnabled,
    pairedRuntimeParkingEnvironmentIds,
    terminalRetentionBudgetEnabled,
    terminalTitleSnapshotAuthorityEnabled
  }
}

export type TerminalWorkspaceFoundation = ReturnType<typeof useTerminalWorkspaceFoundation>
