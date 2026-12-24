import type { Store } from '../persistence/loading-store/store'
import { listEphemeralVmRuntimesCachedAsync } from '../../shared/remote-runtime/ephemeral-vm-store/ephemeral-vm-runtime-store-async'
import { writeEphemeralVmRuntimeStatus } from '../../shared/remote-runtime/ephemeral-vm-store/ephemeral-vm-runtime-store-mutations'
import type {
  EphemeralVmCleanupOwner,
  EphemeralVmRuntimeRecord
} from '../../shared/remote-runtime/ephemeral-vm-store/ephemeral-vm-runtimes'
import { ephemeralVmFailureFromError } from '../../shared/remote-runtime/ephemeral-vm-recipes/ephemeral-vm-failure-copy'
import { getRuntimeRecipeContext } from '../ipc/ephemeral-vm/ephemeral-vm-recipe-context'
import { invalidateRuntimeEnvironmentTransport } from '../ipc/runtime-environments/runtime-environments'
import { retireRemovedRuntimeEnvironment } from '../ipc/runtime-environments/catalog/runtime-environment-removal-cleanup'
import { releaseEphemeralVmRuntimeEnvironments } from './runtime-environment-release'
import { cleanupEphemeralVmRuntime } from './runtime-service'
import { removeEphemeralVmRuntimeSshTarget } from './runtime-ssh-cleanup'
import { removeRuntimeOwnedSshTarget } from './runtime-ssh'
import { isEphemeralVmProvisionLive } from './runtime-provisioning-persistence'

/** Destroys a recorded VM and releases what Orca holds for it. The one path for the desktop's
 *  cleanup and a failed CLI create; concurrent calls share one destroy run. */
export async function cleanupOwnedEphemeralVmRuntime(
  store: Store,
  userDataPath: string,
  runtimeId: string,
  owner?: EphemeralVmCleanupOwner
): Promise<EphemeralVmRuntimeRecord> {
  const readRuntime = async () => {
    const current = (await listEphemeralVmRuntimesCachedAsync(userDataPath)).find(
      (entry) => entry.id === runtimeId
    )
    if (owner && current?.workspaceId !== owner.workspaceId) {
      throw new Error('VM workspace ownership changed before cleanup.')
    }
    return current
  }
  const runtime = await readRuntime()
  if (!runtime) {
    throw new Error(`Unknown ephemeral VM runtime: ${runtimeId}`)
  }
  if (runtime.status === 'provisioning' && isEphemeralVmProvisionLive(runtime.id)) {
    // Why: don't mark a create in flight as cleanup_failed; its own outcome settles the row.
    throw new Error(`Ephemeral VM runtime is still provisioning: ${runtime.id}`)
  }
  let result
  if (runtime.cleanupStatus === 'succeeded') {
    result = { ok: true as const, runtime, skipped: false }
  } else {
    let resolved: Awaited<ReturnType<typeof getRuntimeRecipeContext>> | undefined
    try {
      resolved = await getRuntimeRecipeContext(store, userDataPath, runtime.id)
    } catch (error) {
      // Preserve a concurrent cleanup that already succeeded while recipe lookup waited.
      const latest = await readRuntime()
      if (latest?.status === 'cleaned' || latest?.cleanupStatus === 'succeeded') {
        result = {
          ok: true as const,
          runtime: latest,
          skipped: latest.cleanupStatus === 'disabled'
        }
      } else {
        const failed = await writeEphemeralVmRuntimeStatus(
          userDataPath,
          runtime.id,
          {
            status: 'cleanup_failed',
            cleanupStatus: 'failed',
            cleanupLastAttemptAt: Date.now(),
            cleanupLastError: ephemeralVmFailureFromError(error)
          },
          { status: latest?.status ?? runtime.status, workspaceId: owner?.workspaceId }
        )
        return removeEphemeralVmRuntimeSshTarget({
          userDataPath,
          runtime: failed,
          removeTarget: removeRuntimeOwnedSshTarget
        })
      }
    }
    if (resolved) {
      result = await cleanupEphemeralVmRuntime({
        userDataPath,
        repoPath: resolved.repoPath,
        recipe: resolved.recipe,
        runtimeId: runtime.id,
        expectedWorkspaceId: owner?.workspaceId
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
