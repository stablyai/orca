import { resolveOwner } from '@/lib/workspace/ownership/resolve-owner'
import { hostRouteForAuthority } from '@/runtime/rpc/targets/runtime-client-target'
import type { AppState } from '@/store/types'
import {
  getRepoExecutionHostId,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { isGitRepoKind } from '../../../../../shared/repository/repo-kind'

export type WorkspaceForkSource = {
  worktreeId: string
  hostId?: ExecutionHostId
}

export function resolveWorkspaceForkSource(state: AppState, source: WorkspaceForkSource) {
  const owner = resolveOwner(state, { workspaceId: source.worktreeId, hostId: source.hostId })
  if (owner.kind !== 'resolved' || owner.owner.at !== 'local') {
    return null
  }
  const { target } = hostRouteForAuthority(owner.owner)
  const hostId: ExecutionHostId =
    target.kind === 'environment' ? toRuntimeExecutionHostId(target.environmentId) : 'local'
  const worktree = state.getKnownWorktreeById(source.worktreeId, hostId)
  const repo =
    worktree &&
    state.repos.find((row) => row.id === worktree.repoId && getRepoExecutionHostId(row) === hostId)
  if (
    !worktree ||
    !repo ||
    !isGitRepoKind(repo) ||
    worktree.isArchived ||
    worktree.isBare ||
    !worktree.branch?.trim()
  ) {
    return null
  }
  return { worktree, repo, hostId, target }
}
