import { getAppEnvironment } from '#shared/app-lifecycle/app-environment'
import type { Store } from '../persistence/loading-store/store'
import { findWorkspaceEphemeralVmRuntime } from '../../shared/remote-runtime/ephemeral-vm-store/ephemeral-vm-workspace-runtime'
import { suspendEphemeralVmRuntime } from './runtime-service'
import { disconnectRuntimeOwnedSshTarget } from './runtime-ssh'
import { getRuntimeRecipeContext } from '../ipc/ephemeral-vm/ephemeral-vm-recipe-context'
import {
  EphemeralVmFailureError,
  pickEphemeralVmFailureCode
} from '../../shared/remote-runtime/ephemeral-vm-recipes/ephemeral-vm-failure-copy'

export async function suspendEphemeralVmWorkspace(
  store: Store,
  workspaceId: string,
  assertOwner?: () => void
): Promise<void> {
  const userDataPath = getAppEnvironment().getPath('userData')
  const readRuntime = () => findWorkspaceEphemeralVmRuntime(userDataPath, workspaceId)
  assertOwner?.()
  const runtime = readRuntime()
  if (!runtime) {
    return
  }
  const recipeContext = await getRuntimeRecipeContext(store, userDataPath, runtime.id)
  assertOwner?.()
  const latest = readRuntime()
  if (
    !latest ||
    latest.id !== runtime.id ||
    latest.status === 'cleaned' ||
    latest.cleanupStatus === 'succeeded'
  ) {
    return
  }
  const result = await suspendEphemeralVmRuntime({
    userDataPath,
    repoPath: recipeContext.repoPath,
    recipe: recipeContext.recipe,
    runtimeId: runtime.id
  })
  if (!result.ok) {
    throw new EphemeralVmFailureError({
      error: result.error,
      ...pickEphemeralVmFailureCode(result)
    })
  }
  // Recovery needs a fresh confirmation even if the stored VM status was already suspended.
  if (assertOwner && result.skipped) {
    throw new Error('workspace_vm_suspend_unconfirmed')
  }
  // A skipped suspend leaves the VM running, so its SSH connection must remain live.
  if (runtime.connectionMode === 'ssh' && !result.skipped) {
    // Keep a successfully suspended VM resume-eligible even if local SSH teardown fails.
    await disconnectRuntimeOwnedSshTarget(runtime.sshTargetId).catch(() => undefined)
  }
}
