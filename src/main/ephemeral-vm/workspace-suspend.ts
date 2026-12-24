import { app } from 'electron'
import type { Store } from '../persistence/loading-store/store'
import { findWorkspaceEphemeralVmRuntime } from '../../shared/remote-runtime/ephemeral-vm-store/ephemeral-vm-workspace-runtime'
import { suspendEphemeralVmRuntime } from './runtime-service'
import { runEphemeralVmWorkspaceLifecycle } from './runtime-cleanup-control'
import { disconnectRuntimeOwnedSshTarget } from './runtime-ssh'
import { getRuntimeRecipeContext } from '../ipc/ephemeral-vm/ephemeral-vm-recipe-context'
import {
  EphemeralVmFailureError,
  pickEphemeralVmFailureCode
} from '../../shared/remote-runtime/ephemeral-vm-recipes/ephemeral-vm-failure-copy'

export async function suspendEphemeralVmWorkspace(
  store: Store,
  workspaceId: string
): Promise<void> {
  const userDataPath = app.getPath('userData')
  const runtime = findWorkspaceEphemeralVmRuntime(userDataPath, workspaceId)
  if (!runtime) {
    return
  }
  await runEphemeralVmWorkspaceLifecycle({ userDataPath, runtimeId: runtime.id }, async () => {
    const recipeContext = await getRuntimeRecipeContext(store, userDataPath, runtime.id)
    const result = await suspendEphemeralVmRuntime({
      userDataPath,
      repoPath: recipeContext.repoPath,
      recipe: recipeContext.recipe,
      runtimeId: runtime.id,
      expectedWorkspaceId: workspaceId
    })
    if (!result.ok) {
      throw new EphemeralVmFailureError({
        error: result.error,
        ...pickEphemeralVmFailureCode(result)
      })
    }
    // A skipped suspend leaves the VM running, so its SSH connection must remain live.
    if (result.runtime.connectionMode === 'ssh' && !result.skipped) {
      await disconnectRuntimeOwnedSshTarget(result.runtime.sshTargetId).catch(() => undefined)
    }
  })
}
