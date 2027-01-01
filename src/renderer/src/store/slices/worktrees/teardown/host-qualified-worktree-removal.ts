/** Pin every removal step to confirmed host; same repoId::path on another machine may hold different uncommitted work (STA-4343). */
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
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import { RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'
import {
  isRuntimeRepoNotFoundError,
  isRuntimeSelectorNotFoundError
} from '../listing/runtime-worktree-rpc-errors'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { runtimeEnvironmentPairingId } from '@/runtime/hosts/teammate-views/teammate-view-environment'
import { captureRuntimeEnvironmentMachine } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { captureWorktreeOperationGenerationGuard } from '@/lib/workspace/ownership/worktree-operation-generation'
import { getWorktreeRemovalHostChangedError } from '../listing/worktree-slice-constants'
import { resolveSameIdSurvivingHostId } from './host-qualified-worktree-row-removal'
import { ambiguousWorkspaceOwnerMessage } from '@/lib/workspace/ownership/duplicate-paired-servers'
import type { AppStoreGet } from '../../../types'

function isUnambiguousOrphanForget(state: ReturnType<AppStoreGet>, worktreeId: string): boolean {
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
  get: AppStoreGet,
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
  get: AppStoreGet,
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
  // A replacement can reuse the same route and revision while archive hooks are checked.
  const pairingId =
    removalRoute?.runtimeEnvironmentId &&
    runtimeEnvironmentPairingId(removalRoute.runtimeEnvironmentId)
  const machine = pairingId ? captureRuntimeEnvironmentMachine(pairingId) : null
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
          () => (machine && !machine.isCurrent() ? null : resolveRemovalRoute())
        )
      : null,
    sameIdSurvivesOnAnotherHost: sameIdSurvivingHostId !== null,
    sameIdSurvivingHostId
  }
}

export function shouldFallbackToForgetLocal(args: {
  error: unknown
  repoId: string
  paired: boolean
  samePairing: () => boolean
  proofRuntimeId: string | undefined
  targetKind: RuntimeClientTarget['kind']
  forgetLocalOnly: boolean
  requireMissingCheckout: boolean
}): boolean {
  if (isPairedWebClientWindow() || args.forgetLocalOnly) {
    return false
  }
  const { error } = args
  if (args.paired) {
    return (
      args.samePairing() &&
      (!args.proofRuntimeId ||
        (error instanceof RuntimeRpcCallError &&
          error.response._meta?.runtimeId === args.proofRuntimeId)) &&
      (isRuntimeRepoNotFoundError(error) || isRuntimeSelectorNotFoundError(error))
    )
  }
  return (
    args.targetKind === 'local' &&
    !args.requireMissingCheckout &&
    !(error instanceof RuntimeRpcCallError) &&
    readIpcErrorDetail(error) === `Repo not found: ${args.repoId}`
  )
}
