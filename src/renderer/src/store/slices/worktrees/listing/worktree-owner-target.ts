import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import {
  resolveOwner,
  runtimeTargetForWorkspaceOwner
} from '@/lib/workspace/ownership/resolve-owner'
import { hostRouteForAuthority, type HostRoute } from '@/runtime/rpc/targets/runtime-client-target'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { AppState } from '../../../types'
import { ambiguousWorkspaceOwnerMessage } from '@/lib/workspace/ownership/duplicate-paired-servers'
import { getWorktreeRemovalAmbiguousError } from './worktree-slice-constants'

/** Transport to the worktree's owner (on `executionHostId` when given), or `null` when unresolved. */
export function tryRuntimeTargetForWorktreeOwner(
  state: AppState,
  worktreeId: string,
  executionHostId?: ExecutionHostId
): RuntimeClientTarget | null {
  return runtimeTargetForWorkspaceOwner(state, {
    workspaceId: worktreeId,
    ...(executionHostId ? { hostId: executionHostId } : {})
  })
}

/** {@link tryRuntimeTargetForWorktreeOwner}, refusing an unresolved owner. */
export function runtimeTargetForWorktreeOwner(
  state: AppState,
  worktreeId: string,
  executionHostId?: ExecutionHostId
): RuntimeClientTarget {
  const target = tryRuntimeTargetForWorktreeOwner(state, worktreeId, executionHostId)
  if (!target) {
    // Why only unqualified: a named host picks its own row, so twins cannot be the cause.
    throw new Error(
      executionHostId
        ? getWorktreeRemovalAmbiguousError()
        : ambiguousWorkspaceOwnerMessage(state, worktreeId)
    )
  }
  return target
}

/** The owner's transport and place together (on `executionHostId` when given), refusing an unresolved owner. */
export function hostRouteForWorktreeOwner(
  state: AppState,
  worktreeId: string,
  executionHostId?: ExecutionHostId
): HostRoute {
  const match = resolveOwner(state, {
    workspaceId: worktreeId,
    ...(executionHostId ? { hostId: executionHostId } : {})
  })
  if (match.kind !== 'resolved') {
    throw new Error(ambiguousWorkspaceOwnerMessage(state, worktreeId))
  }
  return hostRouteForAuthority(match.owner)
}
