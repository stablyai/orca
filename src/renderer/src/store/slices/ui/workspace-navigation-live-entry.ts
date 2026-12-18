import {
  canActivateWorktree,
  legacyNavigationRow
} from '@/lib/workspace/activation/workspace-navigation-target'
import {
  getWorktreeIdFromVisitKey,
  getWorktreeVisitKey
} from '@/lib/workspace/activation/worktree-visit-recency'
import { isWorkspaceOwnedByThisWindow } from '@/lib/workspace/ownership/window-ownership-client'
import { resolveWorkspaceAuthority } from '@/lib/workspace/ownership/workspace-catalog-authority'
import { findIndexedWorktreeOwnerForHost } from '@/lib/workspace/ownership/worktree-runtime-owner-index'
import { resolveQualifiedIndexedFolderWorkspace } from '@/store/folder-workspaces/folder-workspace-record-index'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import type { WindowOwnershipSnapshot } from '../../../../../shared/window-ownership/window-claims'
import { getExecutionHostIdFromWorktreeHostIdentity } from '../../../../../shared/worktree/host-qualified-identity'
import { parseWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { AppState } from '../../types'

export type WorkspaceCatalog = Pick<AppState, 'folderWorkspaces' | 'worktreesByRepo'> &
  Partial<
    Pick<
      AppState,
      'projectGroups' | 'repos' | 'deleteStateByWorktreeId' | 'detectedWorktreesByRepo'
    >
  >

function visitTarget(state: WorkspaceCatalog, id: string, host?: ExecutionHostId) {
  const scope = parseWorkspaceKey(id)
  if (scope?.type === 'folder') {
    const folder = resolveQualifiedIndexedFolderWorkspace(state, scope.folderWorkspaceId, host)
    if (folder.kind !== 'selected') {
      return
    }
    const hostId = folder.value.hostId
    const authority = resolveWorkspaceAuthority(state, id, hostId)
    return authority && { hostId, row: { id, hostId }, authorityKey: authority.authorityKey }
  }
  const authority = resolveWorkspaceAuthority(state, id, host)
  if (!authority) {
    return
  }
  const rows = selectWorktreesByRepo(state)
  for (const hostId of host ? [host] : authority.hosts) {
    const row =
      findIndexedWorktreeOwnerForHost(rows, id, hostId) ?? legacyNavigationRow(state, id, hostId)
    if (row) {
      return { hostId, row, authorityKey: authority.authorityKey }
    }
  }
  return undefined
}

export function workspaceVisitKey(
  state: WorkspaceCatalog,
  id: string,
  hostId: ExecutionHostId | null | undefined
): string {
  return getWorktreeVisitKey(id, hostId ?? visitTarget(state, id)?.hostId)
}

// A bare legacy visit is safe to replay only while the catalog identifies one owner.
export function resolveWorkspaceHistoryEntry(
  entry: string,
  state: WorkspaceCatalog,
  snapshot?: WindowOwnershipSnapshot
) {
  const id = getWorktreeIdFromVisitKey(entry)
  const host = getExecutionHostIdFromWorktreeHostIdentity(entry)
  const target = visitTarget(state, id, host)
  return target &&
    canActivateWorktree(state, target.row) &&
    isWorkspaceOwnedByThisWindow(id, target.hostId, snapshot)
    ? { id, hostId: target.hostId, authorityKey: target.authorityKey }
    : undefined
}
