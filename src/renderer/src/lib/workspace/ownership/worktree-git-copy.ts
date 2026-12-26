import { useAppStore } from '@/store/index'
import type { WorktreeOperationRouteState } from './worktree-operation-route'
import type { AppState } from '@/store/types'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import {
  getSshTargetIdForExecutionHost,
  parseRoutableExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { getKnownExecutionHostIdForWorktree } from './worktree-runtime-owner'
import { getActiveWorkspaceExecutionHostId } from './active-workspace-host'
import { worktreeGitRows } from './worktree-git-rows'
import type { GitPushTarget } from '../../../../../shared/worktree/types'
import { resolveOwner, runtimeTargetForWorkspaceOwner } from './resolve-owner'
import { hostRouteForAuthority } from '@/runtime/rpc/targets/runtime-client-target'

/**
 * One host's copy of a worktree, for git work whose answer is written back to the store. Worktree
 * ids are `repoId::path` and repeat across hosts, so the transport, the SSH target and the copy
 * the answer lands on must all come from this one resolution.
 */
export type WorktreeGitCopy = {
  readonly worktreeId: string
  /** The copy's host; null only when no row places it, which leaves a same-id twin untouched. */
  readonly hostId: ExecutionHostId | null
  readonly connectionId: string | undefined
  readonly transport: RuntimeClientTarget
}

/**
 * The selected copy's host, else the owner's when the unqualified owner resolves. An ambiguous twin
 * with no selection stays unplaced, so its git calls refuse instead of guessing a copy.
 */
export function worktreeGitCopyHostId(
  state: WorktreeOperationRouteState,
  worktreeId: string
): ExecutionHostId | null {
  const selected = getActiveWorkspaceExecutionHostId(state, worktreeId)
  if (selected) {
    return parseRoutableExecutionHostId(selected)?.id ?? null
  }
  if (!runtimeTargetForWorkspaceOwner(state, { workspaceId: worktreeId })) {
    return null
  }
  return (
    parseRoutableExecutionHostId(getKnownExecutionHostIdForWorktree(state, worktreeId))?.id ?? null
  )
}

/**
 * Resolves `worktreeId` on `hostId`, or on the selected copy when no host is named. Null when the
 * owner's transport is unknown, so callers skip the call instead of reading the path locally.
 */
export function resolveWorktreeGitCopy(
  state: WorktreeOperationRouteState,
  worktreeId: string,
  hostId?: ExecutionHostId | null
): WorktreeGitCopy | null {
  const copyHostId = hostId ?? worktreeGitCopyHostId(state, worktreeId)
  const match = resolveOwner(state, {
    workspaceId: worktreeId,
    ...(copyHostId ? { hostId: copyHostId } : {})
  })
  if (match.kind !== 'resolved') {
    return null
  }
  // A visible twin may own the bare id while the selected companion is only detected.
  const { target, at } = hostRouteForAuthority(match.owner)
  return {
    worktreeId,
    hostId: copyHostId,
    connectionId: getSshTargetIdForExecutionHost(at) ?? undefined,
    transport: target
  }
}

/** {@link resolveWorktreeGitCopy} against the live store. */
export function resolveWorktreeGitCopyNow(
  worktreeId: string,
  hostId?: ExecutionHostId | null
): WorktreeGitCopy | null {
  return resolveWorktreeGitCopy(useAppStore.getState(), worktreeId, hostId)
}

/** The selected copy's host, for a callback that must keep answering for it after a switch. */
export function useWorktreeGitCopyHostId(worktreeId: string | null): ExecutionHostId | null {
  return useAppStore((state) => (worktreeId ? worktreeGitCopyHostId(state, worktreeId) : null))
}

/**
 * The publish target of one copy. Ids repeat across hosts, so an id-keyed lookup could hand a Create
 * PR or refresh the other copy's remote and branch; with no host, only a lone copy answers.
 */
export function worktreeCopyPushTarget(
  state: AppState,
  worktreeId: string,
  hostId: ExecutionHostId | null
): GitPushTarget | undefined {
  return worktreeGitRows(state, worktreeId, hostId).row?.pushTarget
}
