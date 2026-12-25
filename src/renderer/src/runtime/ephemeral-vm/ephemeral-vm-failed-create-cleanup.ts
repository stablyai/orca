import type { WorktreeCreationRequest } from '@/lib/workspace/creation/pending-worktree-creation'
import type { AppState } from '@/store/types'
import { ephemeralVmCleanupErrorText, reportVmCleanupFailure } from './ephemeral-vm-error-copy'

/** Resolves false when any cleanup step failed and the VM or its project may remain. */
export async function cleanupFailedEphemeralVmWorkspace(
  request: WorktreeCreationRequest,
  deleteProjectHostSetup: AppState['deleteProjectHostSetup']
): Promise<boolean> {
  if (!request.ephemeralVmRuntimeId) {
    return true
  }
  try {
    if (
      request.ephemeralVmCheckoutMode === 'provisioned-root' &&
      request.workspaceRunContext?.projectHostSetupId
    ) {
      const { projectHostSetupId: setupId, hostId } = request.workspaceRunContext
      const deleted = await deleteProjectHostSetup({ setupId, hostId })
      if (deleted == null) {
        throw new Error('Could not confirm project host rollback.')
      }
    }
    const runtime = await window.api.ephemeralVm.cleanup({
      runtimeId: request.ephemeralVmRuntimeId
    })
    if (runtime.status !== 'cleaned' || runtime.cleanupStatus !== 'succeeded') {
      throw new Error(
        ephemeralVmCleanupErrorText(runtime) ??
          `VM ${request.ephemeralVmRuntimeId} was not destroyed.`
      )
    }
    return true
  } catch (error) {
    console.error('Failed to clean up VM after workspace creation ended:', error)
    reportVmCleanupFailure(error)
    return false
  }
}
