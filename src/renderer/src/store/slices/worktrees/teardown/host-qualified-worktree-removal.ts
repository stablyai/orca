/** Pin every removal step to confirmed host; same repoId::path on another machine may hold different uncommitted work (STA-4343). */
import type { WorktreeSliceGet } from '../listing/worktree-slice-types'
import {
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import {
  resolveWorktreeOperationRoute,
  resolveWorktreeOperationRouteForHost,
  type WorktreeOperationRoute
} from '@/lib/workspace/ownership/worktree-operation-route'
import { captureWorktreeOperationGenerationGuard } from '@/lib/workspace/ownership/worktree-operation-generation'
import { getWorktreeRemovalHostChangedError } from '../listing/worktree-slice-constants'
import {
  hasConflictingRemovalOwner,
  captureRemovalOwner,
  resolveSameIdSurvivingHostId
} from './host-qualified-worktree-row-removal'
import { ambiguousWorkspaceOwnerMessage } from '@/lib/workspace/ownership/duplicate-paired-servers'

/** Resolve confirmed host when given, otherwise use focus-free owner routing. */
function resolveHostQualifiedRemovalRoute(
  get: WorktreeSliceGet,
  worktreeId: string,
  requiredExecutionHostId: ExecutionHostId | null
): WorktreeOperationRoute | null {
  return requiredExecutionHostId
    ? resolveWorktreeOperationRouteForHost(get(), worktreeId, requiredExecutionHostId)
    : resolveWorktreeOperationRoute(get(), worktreeId)
}

export type HostQualifiedRemovalStart =
  | { ok: false; error: string }
  | {
      ok: true
      removalRoute: WorktreeOperationRoute
      hostId: ExecutionHostId
      removalGenerationGuard: ReturnType<typeof captureWorktreeOperationGenerationGuard>
      removedOwner: ReturnType<typeof captureRemovalOwner>
      sameIdSurvivingHostId: ExecutionHostId | null
    }

/**
 * Resolve the route a removal may run on. A caller that confirmed one host's
 * row fails closed unless the route still lands on exactly that host.
 */
export function beginHostQualifiedRemoval(
  get: WorktreeSliceGet,
  worktreeId: string,
  requiredExecutionHostId: ExecutionHostId | null,
  ignoreWorkspaceCleanupScanSurvivors = false
): HostQualifiedRemovalStart {
  const resolveRemovalRoute = (): WorktreeOperationRoute | null =>
    resolveHostQualifiedRemovalRoute(get, worktreeId, requiredExecutionHostId)
  const removalRoute = resolveRemovalRoute()
  const hostId =
    requiredExecutionHostId ??
    removalRoute?.executionHostId ??
    (removalRoute?.runtimeEnvironmentId
      ? toRuntimeExecutionHostId(removalRoute.runtimeEnvironmentId)
      : undefined)
  const removedOwner = captureRemovalOwner(get(), worktreeId, hostId, removalRoute)
  if (
    !removalRoute ||
    !hostId ||
    !removedOwner.authority ||
    hasConflictingRemovalOwner(get(), worktreeId, hostId, removedOwner)
  ) {
    // Early refusal bypasses removal’s catch; clear optimistic deleting state or its spinner outlives the toast.
    get().clearWorktreeDeleteState(worktreeId, requiredExecutionHostId ?? undefined)
    return { ok: false, error: ambiguousWorkspaceOwnerMessage(get(), worktreeId) }
  }
  // Fail closed rather than delete on a host the caller never confirmed.
  if (requiredExecutionHostId && removalRoute.executionHostId !== requiredExecutionHostId) {
    get().clearWorktreeDeleteState(worktreeId, requiredExecutionHostId ?? undefined)
    return { ok: false, error: getWorktreeRemovalHostChangedError() }
  }
  const sameIdSurvivingHostId = resolveSameIdSurvivingHostId(
    get(),
    worktreeId,
    hostId,
    ignoreWorkspaceCleanupScanSurvivors,
    removedOwner
  )
  return {
    ok: true,
    removalRoute,
    hostId,
    removalGenerationGuard: captureWorktreeOperationGenerationGuard(
      get,
      worktreeId,
      removalRoute,
      () =>
        new Error(
          requiredExecutionHostId
            ? getWorktreeRemovalHostChangedError()
            : ambiguousWorkspaceOwnerMessage(get(), worktreeId)
        ),
      // Recheck with the same confirmed/focus-free resolver or stable ownership can falsely appear changed.
      resolveRemovalRoute
    ),
    removedOwner,
    sameIdSurvivingHostId
  }
}
