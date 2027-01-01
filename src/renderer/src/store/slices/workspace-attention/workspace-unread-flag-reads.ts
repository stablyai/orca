import { selectSidebarFilterState } from '@/lib/workspace/sidebar-visibility/sidebar-filter-actions'
import { parseWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import { findKnownWorktreeById } from '../worktrees/listing/detected-worktree-meta'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { FolderWorkspace } from '../../../../../shared/folder-workspaces/folder-workspace-types'
import { getFolderWorkspaceHostId } from '../../../../../shared/folder-workspaces/folder-workspace-host-id'
import type { AppState } from '../../types'
import { directHostByRelayedWslHost } from '@/runtime/hosts/relayed-wsl-hosts/relayed-wsl-direct-hosts'
import { getVisibleSidebarHostIdSet } from '../../../../../shared/sidebar-list/hosts/host-filtering'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'

// Read-only lookups of the persisted workspace flag and the row it lives on.

/** Same-id folder rows: the on-screen host's, else the one the sidebar's host filter lists. */
export function folderRowToMark(
  state: AppState,
  worktreeId: string,
  folderWorkspaceId: string
): FolderWorkspace | undefined {
  const onScreenHost = onScreenHostId(state, worktreeId)
  if (onScreenHost) {
    return folderRowOnHost(state, folderWorkspaceId, onScreenHost)
  }
  const { visibleWorkspaceHostIds, workspaceHostScope } = selectSidebarFilterState(state)
  const visibleHosts = getVisibleSidebarHostIdSet(visibleWorkspaceHostIds, workspaceHostScope)
  const hostOf = (row: FolderWorkspace): ExecutionHostId =>
    getFolderWorkspaceHostId(row, state.projectGroups)
  const rows = selectFolderWorkspaces(state).filter((row) => row.id === folderWorkspaceId)
  const listed = visibleHosts ? rows.filter((row) => visibleHosts.has(hostOf(row))) : rows
  const candidates = listed.length > 0 ? listed : rows
  const row = candidates[0]
  const directHostId =
    row && directHostByRelayedWslHost(state, state.runtimeStatusByEnvironmentId).get(hostOf(row))
  return candidates.find((candidate) => hostOf(candidate) === directHostId) ?? row
}

/** The folder row on `host`, or the first same-id row when no host is named. */
export function folderRowOnHost(
  state: AppState,
  folderWorkspaceId: string,
  host: ExecutionHostId | null
): FolderWorkspace | undefined {
  return selectFolderWorkspaces(state).find(
    (workspace) =>
      workspace.id === folderWorkspaceId &&
      (!host || getFolderWorkspaceHostId(workspace, state.projectGroups) === host)
  )
}

/** The host whose row is on screen: the active workspace's, else null (every same-id row). */
export function onScreenHostId(
  state: Pick<AppState, 'activeWorktreeId' | 'activeWorkspaceExecutionHostId'>,
  worktreeId: string
): ExecutionHostId | null {
  return worktreeId === state.activeWorktreeId ? state.activeWorkspaceExecutionHostId : null
}

/** The flag {@link clearWorkspaceUnreadFlag} would clear. */
export function isWorkspaceFlagSet(
  state: Parameters<typeof findKnownWorktreeById>[0] & Pick<AppState, 'projectGroups'>,
  worktreeId: string,
  executionHostId?: ExecutionHostId | null
): boolean {
  const workspaceScope = parseWorkspaceKey(worktreeId)
  if (workspaceScope?.type === 'folder') {
    return selectFolderWorkspaces(state).some(
      (workspace) =>
        workspace.id === workspaceScope.folderWorkspaceId &&
        Boolean(workspace.isUnread) &&
        (!executionHostId ||
          getFolderWorkspaceHostId(workspace, state.projectGroups) === executionHostId)
    )
  }
  return Boolean(findKnownWorktreeById(state, worktreeId, executionHostId ?? undefined)?.isUnread)
}
