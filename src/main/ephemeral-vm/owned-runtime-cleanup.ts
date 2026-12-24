import type { Store } from '../persistence/loading-store/store'
import {
  listEphemeralVmRuntimes,
  updateEphemeralVmRuntimeStatus
} from '../../shared/remote-runtime/ephemeral-vm-store/ephemeral-vm-runtime-store'
import type {
  EphemeralVmCleanupOwner,
  EphemeralVmRuntimeRecord
} from '../../shared/remote-runtime/ephemeral-vm-store/ephemeral-vm-runtimes'
import {
  ephemeralVmFailure,
  ephemeralVmFailureFromError,
  toCleanupLastErrorFields
} from '../../shared/remote-runtime/ephemeral-vm-recipes/ephemeral-vm-failure-copy'
import { getRuntimeRecipeContext } from '../ipc/ephemeral-vm/ephemeral-vm-recipe-context'
import { invalidateRuntimeEnvironmentTransport } from '../ipc/runtime-environments/runtime-environments'
import { retireRemovedRuntimeEnvironment } from '../ipc/runtime-environments/catalog/runtime-environment-removal-cleanup'
import { releaseEphemeralVmRuntimeEnvironments } from './runtime-environment-release'
import { cleanupEphemeralVmRuntime } from './runtime-service'
import { removeEphemeralVmRuntimeSshTarget } from './runtime-ssh-cleanup'
import { removeRuntimeOwnedSshTarget } from './runtime-ssh'
import { isEphemeralVmProvisionLive } from './runtime-provisioning-persistence'

export function assertEphemeralVmCleanupAllowed(runtime: EphemeralVmRuntimeRecord): void {
  if (runtime.status === 'provisioning' && isEphemeralVmProvisionLive(runtime.id)) {
    throw new Error(`Ephemeral VM runtime is still provisioning: ${runtime.id}`)
  }
}

// Report the stop to Settings without persisting a failed attempt for a destroy that never ran.
export function stoppedCleanup(runtime: EphemeralVmRuntimeRecord): EphemeralVmRuntimeRecord {
  return {
    ...runtime,
    cleanupStatus: 'failed',
    ...toCleanupLastErrorFields(ephemeralVmFailure('cleanupStopped'))
  }
}

/** Destroys a recorded VM and releases what Orca holds for it. The one path for the desktop's
 *  cleanup and a failed CLI create; concurrent calls share one destroy run. */
export async function cleanupOwnedEphemeralVmRuntime(
  store: Store,
  userDataPath: string,
  runtimeId: string,
  owner?: EphemeralVmCleanupOwner,
  signal?: AbortSignal
): Promise<EphemeralVmRuntimeRecord> {
  const readRuntime = () => {
    const current = listEphemeralVmRuntimes(userDataPath).find((entry) => entry.id === runtimeId)
    if (owner && current?.workspaceId !== owner.workspaceId) {
      throw new Error('VM workspace ownership changed before cleanup.')
    }
    return current
  }
  const runtime = readRuntime()
  if (!runtime) {
    throw new Error(`Unknown ephemeral VM runtime: ${runtimeId}`)
  }
  if (signal?.aborted) {
    return stoppedCleanup(runtime)
  }
  assertEphemeralVmCleanupAllowed(runtime)
  let result
  if (runtime.cleanupStatus === 'succeeded') {
    result = { ok: true as const, runtime, skipped: false }
  } else {
    let resolved: Awaited<ReturnType<typeof getRuntimeRecipeContext>> | undefined
    try {
      resolved = await getRuntimeRecipeContext(store, userDataPath, runtime.id)
    } catch (error) {
      if (signal?.aborted) {
        return stoppedCleanup(runtime)
      }
      // Preserve a concurrent cleanup that already succeeded while recipe lookup waited.
      const latest = readRuntime()
      if (latest?.status === 'cleaned' || latest?.cleanupStatus === 'succeeded') {
        result = {
          ok: true as const,
          runtime: latest,
          skipped: latest.cleanupStatus === 'disabled'
        }
      } else {
        const failed = updateEphemeralVmRuntimeStatus(userDataPath, runtime.id, {
          status: 'cleanup_failed',
          cleanupStatus: 'failed',
          cleanupLastAttemptAt: Date.now(),
          cleanupLastError: ephemeralVmFailureFromError(error)
        })
        return removeEphemeralVmRuntimeSshTarget({
          userDataPath,
          runtime: failed,
          removeTarget: removeRuntimeOwnedSshTarget
        })
      }
    }
    if (resolved) {
      if (signal?.aborted) {
        return stoppedCleanup(runtime)
      }
      result = await cleanupEphemeralVmRuntime({
        userDataPath,
        repoPath: resolved.repoPath,
        recipe: resolved.recipe,
        runtimeId: runtime.id,
        expectedWorkspaceId: owner?.workspaceId,
        signal
      })
    }
  }
  if (!result) {
    return runtime
  }
  const revision = owner?.pairingRevision
  if (result.ok && revision !== null) {
    try {
      const retire = (environmentId: string): void => {
        void retireRemovedRuntimeEnvironment(
          environmentId,
          invalidateRuntimeEnvironmentTransport,
          store,
          userDataPath
        )
      }
      await releaseEphemeralVmRuntimeEnvironments(userDataPath, runtime, retire, revision)
    } catch {
      // Cleanup of provider resources matters more than hiding a stale local
      // environment row; users can still remove that manually.
    }
  }
  if (!result.ok) {
    return result.runtime
  }
  return removeEphemeralVmRuntimeSshTarget({
    userDataPath,
    runtime: result.runtime,
    removeTarget: removeRuntimeOwnedSshTarget
  })
}
