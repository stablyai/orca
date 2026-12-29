import { getAppEnvironment } from '#shared/app-lifecycle/app-environment'
import type { Store } from '../persistence/loading-store/store'
import { findWorkspaceEphemeralVmRuntime } from '../../shared/remote-runtime/ephemeral-vm-store/ephemeral-vm-workspace-runtime'
import { isContainerRuntime } from '#shared/container-host/container-host-types'
import { suspendEphemeralVmRuntime } from './runtime-service'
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
  const userDataPath = getAppEnvironment().getPath('userData')
  const readRuntime = () => findWorkspaceEphemeralVmRuntime(userDataPath, workspaceId)
  const runtime = readRuntime()
  // A container on this computer keeps running, so its agents continue.
  if (!runtime || isContainerRuntime(runtime)) {
    return
  }
  const recipeContext = await getRuntimeRecipeContext(store, userDataPath, runtime.id)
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
  // A skipped suspend leaves the VM running, so its SSH connection must remain live.
  if (runtime.connectionMode === 'ssh' && !result.skipped) {
    // Keep a successfully suspended VM resume-eligible even if local SSH teardown fails.
    await disconnectRuntimeOwnedSshTarget(runtime.sshTargetId).catch(() => undefined)
  }
}
