import { onPairedWebClientHost } from '@/app-shell/platform/paired-web-client-host'
import { resolveOwnerOfRoute } from '@/lib/workspace/ownership/resolve-owner'
import type {
  WorktreeOperationOwnerRecord,
  WorktreeOperationRoute,
  WorktreeOperationRouteState
} from '@/lib/workspace/ownership/worktree-operation-route'
import { resolveUnstampedRecordHost } from '@/lib/workspace/ownership/worktree-operation-catalog-route'
import {
  resolveExactWorktreeRoute,
  routeForOwner
} from '@/lib/workspace/ownership/worktree-owner-route'
import { findIndexedWorktreeOwnerForHost } from '@/lib/workspace/ownership/worktree-runtime-owner-index'
import { resolveQualifiedIndexedFolderWorkspace } from '@/store/folder-workspaces/folder-workspace-record-index'
import {
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import type { AppState } from '@/store/types'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId,
  toSshExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import {
  authorityKey,
  hostAuthorityFromOperationRoute,
  type HostAuthority
} from '../../../../../../shared/execution-host/host-authority'
import {
  isPathInsideOrEqual,
  normalizeRuntimePathForComparison
} from '../../../../../../shared/file-access/cross-platform-path'
import { resolveFolderWorkspaceRowHost } from '../../../../../../shared/folder-workspaces/folder-workspace-execution-host'
import { folderWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'

export type ContainingWorkspaceState = WorktreeOperationRouteState &
  Pick<AppState, 'folderWorkspaces' | 'worktreesByRepo'>

export type ContainingWorkspaceMatch = {
  worktreeId: string
  rootPath: string
  route: WorktreeOperationRoute
  authority: HostAuthority
}

function resolveWorktreeRowSelection(
  catalogState: WorktreeOperationRouteState,
  worktree: WorktreeOperationOwnerRecord
): { route: WorktreeOperationRoute; authority: HostAuthority } | null {
  let rawRoute: WorktreeOperationRoute | null = null
  if (worktree.hostId || worktree.runtimeOwnerEnvironmentId) {
    const exact = resolveExactWorktreeRoute(catalogState, worktree)
    if (exact.kind !== 'resolved') {
      return null
    }
    rawRoute = exact.route
  } else {
    const hostId = resolveUnstampedRecordHost(catalogState, worktree)
    rawRoute = hostId ? routeForOwner({ hostId }) : null
  }
  if (!rawRoute?.executionHostId) {
    return null
  }
  const qualified = findIndexedWorktreeOwnerForHost(
    selectWorktreesByRepo(catalogState),
    worktree.id,
    rawRoute.executionHostId
  )
  if (qualified && qualified !== worktree) {
    return null
  }
  const effectiveRoute = onPairedWebClientHost(catalogState, rawRoute)
  const owner = resolveOwnerOfRoute(catalogState, worktree.id, effectiveRoute)
  return owner.kind === 'resolved' ? { route: effectiveRoute, authority: owner.owner } : null
}

function resolveFolderRowSelection(
  catalogState: WorktreeOperationRouteState,
  folder: NonNullable<AppState['folderWorkspaces']>[number]
): { route: WorktreeOperationRoute; authority: HostAuthority } | null {
  const folderHost = resolveFolderWorkspaceRowHost(
    {
      folderWorkspaces: [],
      projectGroups: (catalogState.projectGroups ?? []).map((group) => ({
        ...group,
        parentGroupId: group.parentGroupId ?? null
      })),
      repos: catalogState.repos ?? []
    },
    folder
  )
  if (folderHost.kind === 'missing' || folderHost.kind === 'ambiguous') {
    return null
  }
  const rawHostId: ExecutionHostId =
    folderHost.kind === 'local'
      ? LOCAL_EXECUTION_HOST_ID
      : folderHost.kind === 'ssh'
        ? toSshExecutionHostId(folderHost.targetId)
        : toRuntimeExecutionHostId(folderHost.environmentId)
  if (catalogState.projectGroups && catalogState.repos) {
    const selected = resolveQualifiedIndexedFolderWorkspace(catalogState, folder.id, rawHostId)
    if (selected.kind !== 'selected' || selected.value.workspace !== folder) {
      return null
    }
  }
  if (folderHost.kind === 'runtime') {
    return {
      route: { executionHostId: rawHostId, runtimeEnvironmentId: folderHost.environmentId },
      authority: {
        endpoint: { kind: 'environment', environmentId: folderHost.environmentId },
        at: folderHost.sshTargetId
          ? toSshExecutionHostId(folderHost.sshTargetId)
          : LOCAL_EXECUTION_HOST_ID
      }
    }
  }
  const route = onPairedWebClientHost(catalogState, {
    executionHostId: rawHostId,
    runtimeEnvironmentId: null
  })
  const authority = hostAuthorityFromOperationRoute(route)
  return authority && authority !== 'contradictory' ? { route, authority } : null
}

/** Finds the deepest worktree or folder workspace matching `expectedAuthority` that contains `directory`. */
export function findContainingWorkspaceOnHost(
  state: ContainingWorkspaceState,
  expectedAuthority: HostAuthority,
  directory: string
): ContainingWorkspaceMatch | null {
  const catalogState: WorktreeOperationRouteState = {
    ...state,
    activeWorktreeId: null,
    activeWorkspaceExecutionHostId: null
  }
  const expectedKey = authorityKey(expectedAuthority)
  let best: ContainingWorkspaceMatch | null = null
  let bestKeyLength = -1

  const consider = (
    worktreeId: string,
    rootPath: string | undefined,
    selection: { route: WorktreeOperationRoute; authority: HostAuthority } | null
  ) => {
    if (
      !rootPath ||
      !selection ||
      authorityKey(selection.authority) !== expectedKey ||
      !isPathInsideOrEqual(rootPath, directory)
    ) {
      return
    }
    const keyLength = normalizeRuntimePathForComparison(rootPath).length
    if (keyLength > bestKeyLength) {
      best = { worktreeId, rootPath, route: selection.route, authority: selection.authority }
      bestKeyLength = keyLength
    }
  }

  for (const worktrees of Object.values(selectWorktreesByRepo(state))) {
    for (const worktree of worktrees) {
      consider(worktree.id, worktree.path, resolveWorktreeRowSelection(catalogState, worktree))
    }
  }
  for (const folder of selectFolderWorkspaces(state)) {
    consider(
      folderWorkspaceKey(folder.id),
      folder.folderPath,
      resolveFolderRowSelection(catalogState, folder)
    )
  }
  return best
}
