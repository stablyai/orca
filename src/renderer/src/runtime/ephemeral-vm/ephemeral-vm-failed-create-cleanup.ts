import type { WorktreeCreationRequest } from '@/lib/workspace/creation/pending-worktree-creation'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { EphemeralVmRuntimeRecord } from '../../../../shared/remote-runtime/ephemeral-vm-store/ephemeral-vm-runtimes'
import { ephemeralVmCleanupErrorText, reportVmCleanupFailure } from './ephemeral-vm-error-copy'

type FailedCreateCleanupActions = {
  deleteProjectHostSetup: (setupId: string, hostId: ExecutionHostId) => Promise<unknown>
  /** Resolves with the runtime record; a failed destroy resolves rather than rejects. */
  cleanupRuntime: (runtimeId: string) => Promise<EphemeralVmRuntimeRecord>
  reportSetupError: (error: unknown) => void
  reportRuntimeError: (error: unknown) => void
}

/** Resolves false when any cleanup step failed and the VM or its project may remain. */
export async function cleanupFailedEphemeralVmWorkspace(
  request: WorktreeCreationRequest,
  actions: FailedCreateCleanupActions
): Promise<boolean> {
  if (!request.ephemeralVmRuntimeId) {
    return true
  }
  if (
    request.ephemeralVmCheckoutMode === 'provisioned-root' &&
    request.workspaceRunContext?.projectHostSetupId
  ) {
    try {
      const deleted = await actions.deleteProjectHostSetup(
        request.workspaceRunContext.projectHostSetupId,
        request.workspaceRunContext.hostId
      )
      if (deleted == null) {
        throw new Error('Could not confirm project host rollback.')
      }
    } catch (error) {
      actions.reportSetupError(error)
      reportVmCleanupFailure(error)
      return false
    }
  }
  try {
    const runtime = await actions.cleanupRuntime(request.ephemeralVmRuntimeId)
    if (runtime.status !== 'cleaned' || runtime.cleanupStatus !== 'succeeded') {
      throw new Error(
        ephemeralVmCleanupErrorText(runtime) ??
          `VM ${request.ephemeralVmRuntimeId} was not destroyed.`
      )
    }
    return true
  } catch (error) {
    actions.reportRuntimeError(error)
    reportVmCleanupFailure(error)
    return false
  }
}
