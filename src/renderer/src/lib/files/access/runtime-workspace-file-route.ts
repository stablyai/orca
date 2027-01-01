import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { relativePathInsideRoot } from '#shared/file-access/cross-platform-path'
import { findRuntimeWorkspaceFileOwner } from '#shared/file-access/runtime-workspace-file-owner'
import { folderWorkspaceKey, parseWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import type { AppState } from '@/store/types'
import type { workspaceOwnerKeys } from '../../workspace/ownership/worktree-runtime-owner-state'
import { getIndexedAllWorktrees } from '@/store/slices/worktrees/listing/worktree-catalog-index'
import { getExecutionHostIdForWorktree } from '../../workspace/ownership/worktree-runtime-owner'
import {
  resolveOwner,
  runtimeEnvironmentIdUnlessTwin
} from '../../workspace/ownership/resolve-owner'
import { resolveExplicitWorktreeOperationRouteResult } from '../../workspace/ownership/worktree-operation-catalog-route'
import {
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'

export type RuntimeWorkspaceFileRoute = {
  worktreeId: string
  relativePath: string
  executionHostId: ExecutionHostId
}

type WorkspaceFileRouteState = Pick<AppState, (typeof workspaceOwnerKeys)[number]>

function workspaceMatchesExecutionHost(
  state: WorkspaceFileRouteState,
  workspaceId: string,
  executionHostId: ExecutionHostId
): boolean {
  const parsedHost = parseExecutionHostId(executionHostId)
  if (parsedHost?.kind === 'runtime') {
    // Why: a twin matches neither host, so a server's path never opens as the other twin's file.
    return runtimeEnvironmentIdUnlessTwin(state, workspaceId) === parsedHost.environmentId
  }
  if (parsedHost?.kind === 'ssh' && parseWorkspaceKey(workspaceId)?.type === 'folder') {
    // Why: folder workspaces live outside worktree/repo catalogs, so resolve their own owner and reject twins.
    const owner = resolveOwner(state, { workspaceId })
    return (
      owner.kind === 'resolved' &&
      owner.owner.endpoint.kind === 'self' &&
      owner.owner.at === parsedHost.id
    )
  }
  const explicit = resolveExplicitWorktreeOperationRouteResult(state, workspaceId)
  if (explicit.kind === 'resolved') {
    return explicit.route.executionHostId === executionHostId
  }
  return (
    executionHostId === 'local' && getExecutionHostIdForWorktree(state, workspaceId) === 'local'
  )
}

export function findWorkspaceFileRoute(
  state: WorkspaceFileRouteState,
  executionHostId: ExecutionHostId,
  absolutePath: string,
  mayUse: (workspaceId: string) => boolean = () => true
): RuntimeWorkspaceFileRoute | null {
  // Why the path first: it rules out nearly every workspace for less than resolving its host.
  const mayHold = (workspaceId: string, rootPath: string): boolean =>
    relativePathInsideRoot(rootPath, absolutePath) !== null &&
    workspaceMatchesExecutionHost(state, workspaceId, executionHostId) &&
    mayUse(workspaceId)
  const roots = getIndexedAllWorktrees(selectWorktreesByRepo(state)).flatMap((worktree) =>
    mayHold(worktree.id, worktree.path)
      ? [{ workspaceId: worktree.id, rootPath: worktree.path, executionHostId }]
      : []
  )
  for (const workspace of selectFolderWorkspaces(state)) {
    const workspaceId = folderWorkspaceKey(workspace.id)
    if (mayHold(workspaceId, workspace.folderPath)) {
      roots.push({ workspaceId, rootPath: workspace.folderPath, executionHostId })
    }
  }

  const owner = findRuntimeWorkspaceFileOwner(roots, absolutePath, executionHostId)
  return owner && owner.relativePath !== ''
    ? { worktreeId: owner.workspaceId, relativePath: owner.relativePath, executionHostId }
    : null
}

export function findRuntimeWorkspaceFileRoute(
  state: WorkspaceFileRouteState,
  runtimeEnvironmentId: string,
  absolutePath: string
): RuntimeWorkspaceFileRoute | null {
  const ownerId = runtimeEnvironmentId.trim()
  if (!ownerId) {
    return null
  }
  const executionHostId = toRuntimeExecutionHostId(ownerId)
  return findWorkspaceFileRoute(state, executionHostId, absolutePath)
}

/** The workspace on the server's own disk: one it reaches over SSH may have the same path on another machine. */
export function findServerDiskFileRoute(
  state: WorkspaceFileRouteState,
  runtimeEnvironmentId: string,
  absolutePath: string
): RuntimeWorkspaceFileRoute | null {
  return findWorkspaceFileRoute(
    state,
    toRuntimeExecutionHostId(runtimeEnvironmentId),
    absolutePath,
    (workspaceId) => {
      const match = resolveOwner(state, { workspaceId })
      return match.kind === 'resolved' && match.owner.at === LOCAL_EXECUTION_HOST_ID
    }
  )
}
