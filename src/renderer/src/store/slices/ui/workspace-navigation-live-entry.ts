import { canActivateWorktree } from '@/lib/workspace/activation/workspace-navigation-target'
import {
  getWorktreeIdFromVisitKey,
  getWorktreeVisitKey
} from '@/lib/workspace/activation/worktree-visit-recency'
import { isWorkspaceOwnedByThisWindow } from '@/lib/workspace/ownership/window-ownership-client'
import { worktreeOwnerHostIds } from '@/lib/workspace/ownership/workspace-catalog-owner-index'
import {
  findIndexedDetectedWorktrees,
  findIndexedWorktrees,
  findIndexedWorktreeOwnerForHost
} from '@/lib/workspace/ownership/worktree-runtime-owner-index'
import { resolveQualifiedIndexedFolderWorkspace } from '@/store/folder-workspaces/folder-workspace-record-index'
import {
  selectDetectedWorktreesByRepo,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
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

function uniqueVisitHost(state: WorkspaceCatalog, id: string): ExecutionHostId | undefined {
  const scope = parseWorkspaceKey(id)
  if (scope?.type === 'folder') {
    const folder = resolveQualifiedIndexedFolderWorkspace(state, scope.folderWorkspaceId)
    return folder.kind === 'selected' ? folder.value.hostId : undefined
  }
  const rows = selectWorktreesByRepo(state)
  const listed = findIndexedWorktrees(rows, id)
  if (!listed.length) {
    return
  }
  const detected = findIndexedDetectedWorktrees(selectDetectedWorktreesByRepo(state), id)
  if (listed.length === 1 && !detected.length) {
    return worktreeOwnerHostIds(listed[0])[0]
  }

  // One publication must account for every alias, regardless of which catalog supplied it.
  const hosts = new Set<ExecutionHostId>()
  let aliasCount = 0
  for (const owner of [...listed, ...detected]) {
    if (owner.repoId !== listed[0].repoId) {
      return
    }
    const aliases = worktreeOwnerHostIds(owner)
    aliasCount = Math.max(aliasCount, aliases.length)
    aliases.forEach((host) => hosts.add(host))
  }
  return hosts.size === aliasCount
    ? [...hosts].find((host) => findIndexedWorktreeOwnerForHost(rows, id, host))
    : undefined
}

export function workspaceVisitKey(
  state: WorkspaceCatalog,
  id: string,
  hostId: ExecutionHostId | null | undefined
): string {
  return getWorktreeVisitKey(id, hostId ?? uniqueVisitHost(state, id))
}

// A bare legacy visit is safe to replay only while the catalog identifies one owner.
export function resolveWorkspaceHistoryEntry(
  entry: string,
  state: WorkspaceCatalog,
  snapshot?: WindowOwnershipSnapshot
) {
  const id = getWorktreeIdFromVisitKey(entry)
  const host = getExecutionHostIdFromWorktreeHostIdentity(entry)
  const scope = parseWorkspaceKey(id)
  if (scope?.type === 'folder') {
    const folder = resolveQualifiedIndexedFolderWorkspace(state, scope.folderWorkspaceId, host)
    if (folder.kind !== 'selected') {
      return
    }
    const target = { id, hostId: folder.value.hostId }
    return canActivateWorktree(state, target) &&
      isWorkspaceOwnedByThisWindow(id, target.hostId, snapshot)
      ? target
      : undefined
  }
  const rows = selectWorktreesByRepo(state)
  const hostId = host ?? uniqueVisitHost(state, id)
  if (!hostId) {
    return
  }
  const row = findIndexedWorktreeOwnerForHost(rows, id, hostId)
  return row &&
    canActivateWorktree(state, row) &&
    isWorkspaceOwnedByThisWindow(id, hostId, snapshot)
    ? { id, hostId }
    : undefined
}
