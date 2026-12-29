import { parseWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import { findKnownWorktreeById } from '../worktrees/listing/detected-worktree-meta'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { FolderWorkspace } from '../../../../../shared/folder-workspaces/folder-workspace-types'
import { getFolderWorkspaceHostId } from '../../../../../shared/folder-workspaces/folder-workspace-host-id'
import type { AppState } from '../../types'
import { directHostByRelayedWslHost } from '@/runtime/hosts/relayed-wsl-hosts/relayed-wsl-direct-hosts'
import { getVisibleSidebarHostIdSet } from '../../../../../shared/sidebar-list/hosts/host-filtering'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'
import { selectFolderWorkspaceCopies } from '@/store/workspaces/catalog/folder-workspace-record-index'
import { readBotRoster } from '@/lib/bot-catalog-snapshot'
import { resolveWorkspaceAgent } from '#shared/bots/work/workspace-agent-resolution'
import { isThreadHomeRequestOrGroup } from '#shared/folder-workspaces/thread-home'

// Read-only lookups of the persisted workspace flag and the row it lives on.

/** Bot chats name their host. Other folder rows follow the on-screen host or sidebar filter. */
export function folderRowToMark(
  state: AppState,
  worktreeId: string,
  folderWorkspaceId: string,
  chatHostId?: ExecutionHostId
): FolderWorkspace | undefined {
  // Before the bot roster arrives, a home's hidden project group is already absent from Projects.
  if (
    chatHostId &&
    (resolveWorkspaceAgent(readBotRoster(), worktreeId) ||
      selectFolderWorkspaceCopies(state, folderWorkspaceId).some(
        (row) =>
          !isThreadHomeRequestOrGroup(row.projectGroupId) &&
          !state.projectGroups.some((group) => group.id === row.projectGroupId)
      ))
  ) {
    return folderRowOnHost(state, folderWorkspaceId, chatHostId)
  }
  const onScreenHost = onScreenHostId(state, worktreeId)
  if (onScreenHost) {
    return folderRowOnHost(state, folderWorkspaceId, onScreenHost)
  }
  const visibleHosts = getVisibleSidebarHostIdSet(
    state.visibleWorkspaceHostIds,
    state.workspaceHostScope
  )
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
