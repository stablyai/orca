/** Pin every removal step to confirmed host; same repoId::path on another machine may hold different uncommitted work (STA-4343). */
import type { WorktreeSliceGet } from '../listing/worktree-slice-types'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { getRepoIdFromWorktreeId } from '../../../../../../shared/worktree/id'
import {
  getWorktreeOperationOwnerHostIds,
  resolveWorktreeOperationRoute,
  resolveWorktreeOperationRouteForHost,
  resolveWorktreeOperationRouteResult,
  type WorktreeOperationRoute
} from '@/lib/workspace/ownership/worktree-operation-route'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { captureWorktreeOperationGenerationGuard } from '@/lib/workspace/ownership/worktree-operation-generation'
import { getWorktreeRemovalHostChangedError } from '../listing/worktree-slice-constants'
import { resolveSameIdSurvivingHostId } from './host-qualified-worktree-row-removal'
import { ambiguousWorkspaceOwnerMessage } from '@/lib/workspace/ownership/duplicate-paired-servers'

function isUnambiguousOrphanForget(
  state: ReturnType<WorktreeSliceGet>,
  worktreeId: string
): boolean {
  const repoId = getRepoIdFromWorktreeId(worktreeId)
  return (
    resolveWorktreeOperationRouteResult(state, worktreeId).kind === 'missing' &&
    getWorktreeOperationOwnerHostIds(state, worktreeId).length === 0 &&
    !state.repos.some((repo) => repo.id === repoId) &&
    (selectWorktreesByRepo(state)[repoId] ?? []).some((row) => row.id === worktreeId)
  )
}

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
      removalRoute: WorktreeOperationRoute | null
      hostId: ExecutionHostId | undefined
      removalGenerationGuard: ReturnType<typeof captureWorktreeOperationGenerationGuard> | null
      sameIdSurvivesOnAnotherHost: boolean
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
  forgetLocalOnly: boolean,
  ignoreWorkspaceCleanupScanSurvivors = false
): HostQualifiedRemovalStart {
  const resolveRemovalRoute = (): WorktreeOperationRoute | null =>
    resolveHostQualifiedRemovalRoute(get, worktreeId, requiredExecutionHostId)
  const removalRoute = resolveRemovalRoute()
  // Allow forgetting a lone orphaned row whose project is gone without weakening ambiguous-owner guards.
  const canForgetUnambiguousOrphan =
    !removalRoute &&
    forgetLocalOnly &&
    !requiredExecutionHostId &&
    !isPairedWebClientWindow() &&
    isUnambiguousOrphanForget(get(), worktreeId)
  if (
    !removalRoute &&
    !canForgetUnambiguousOrphan &&
    (!forgetLocalOnly || !requiredExecutionHostId)
  ) {
    // Early refusal bypasses removal’s catch; clear optimistic deleting state or its spinner outlives the toast.
    get().clearWorktreeDeleteState(worktreeId)
    return { ok: false, error: ambiguousWorkspaceOwnerMessage(get(), worktreeId) }
  }
  // Fail closed rather than delete on a host the caller never confirmed.
  if (
    requiredExecutionHostId &&
    removalRoute &&
    removalRoute.executionHostId !== requiredExecutionHostId
  ) {
    get().clearWorktreeDeleteState(worktreeId)
    return { ok: false, error: getWorktreeRemovalHostChangedError() }
  }
  const sameIdSurvivingHostId = resolveSameIdSurvivingHostId(
    get(),
    worktreeId,
    requiredExecutionHostId,
    ignoreWorkspaceCleanupScanSurvivors
  )
  return {
    ok: true,
    removalRoute,
    hostId: removalRoute?.executionHostId ?? requiredExecutionHostId ?? undefined,
    removalGenerationGuard: removalRoute
      ? captureWorktreeOperationGenerationGuard(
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
        )
      : null,
    sameIdSurvivesOnAnotherHost: sameIdSurvivingHostId !== null,
    sameIdSurvivingHostId
  }
}
