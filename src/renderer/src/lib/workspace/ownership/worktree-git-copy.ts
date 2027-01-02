import { useAppStore } from '@/store/index'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import type { WorktreeOperationRouteState } from './worktree-operation-route'
import type { AppState } from '@/store/types'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import {
  getSshTargetIdForExecutionHost,
  parseRoutableExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { getKnownExecutionHostIdForWorktree } from './worktree-runtime-owner'
import { getActiveWorkspaceExecutionHostId } from './active-workspace-host'
import { workspaceOwnerKeys } from './worktree-runtime-owner-state'
import { worktreeGitRows } from './worktree-git-rows'
import { worktreeOwnerHostIds, worktreeOwnerMatchesHost } from './workspace-catalog-owner-index'
import { resolveUnstampedRecordHost } from './worktree-operation-catalog-route'
import type { GitPushTarget, Worktree } from '#shared/worktree/types'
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

/** The host of the copy `row` describes, which a selected same-id twin must not replace. */
function worktreeRowGitCopyHostId(
  state: Pick<AppState, (typeof workspaceOwnerKeys)[number]>,
  row: Worktree
): ExecutionHostId | null {
  const selected = worktreeGitCopyHostId(state, row.id)
  if (!worktreeGitRows(state, row.id, null).isTwin) {
    return selected
  }
  const stamped = row.hostId || row.runtimeOwnerEnvironmentId
  const hostId = stamped ? row.hostId : resolveUnstampedRecordHost(state, row)
  if (!stamped && !hostId) {
    return selected
  }
  const owner = { ...row, hostId: hostId ?? undefined }
  return selected && worktreeOwnerMatchesHost(owner, selected)
    ? selected
    : (parseRoutableExecutionHostId(worktreeOwnerHostIds(owner)[0])?.id ?? null)
}

/**
 * The host of `row`'s copy, or of the selected one when no row is given, for a callback that must
 * keep answering for it after a switch.
 */
export function useWorktreeGitCopyHostId(
  worktreeId: string | null,
  row?: Worktree | null
): ExecutionHostId | null {
  return useAppStoreFields(workspaceOwnerKeys, (state) =>
    row
      ? worktreeRowGitCopyHostId(state, row)
      : worktreeId
        ? worktreeGitCopyHostId(state, worktreeId)
        : null
  )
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
