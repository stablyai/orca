import type { Store } from '../persistence/loading-store/store'
import { listEphemeralVmRuntimesCachedAsync } from '../../shared/remote-runtime/ephemeral-vm-store/ephemeral-vm-runtime-store-async'
import { writeEphemeralVmRuntimeStatus } from '../../shared/remote-runtime/ephemeral-vm-store/ephemeral-vm-runtime-store-mutations'
import type { EphemeralVmRuntimeRecord } from '../../shared/remote-runtime/ephemeral-vm-store/ephemeral-vm-runtimes'
import { ephemeralVmFailureFromError } from '../../shared/remote-runtime/ephemeral-vm-recipes/ephemeral-vm-failure-copy'
import { getRuntimeRecipeContext } from '../ipc/ephemeral-vm/ephemeral-vm-recipe-context'
import { releaseOwnedEphemeralVmRuntimeEnvironments } from './runtime-environment-release'
import { cleanupEphemeralVmRuntime } from './runtime-service'
import { removeEphemeralVmRuntimeSshTarget } from './runtime-ssh-cleanup'
import { removeRuntimeOwnedSshTarget } from './runtime-ssh'
import { isEphemeralVmProvisionLive } from './runtime-provisioning-persistence'

type CleanupOwner = { workspaceId: string | null; pairingRevision?: number | null }

const ownedCleanups = new Map<
  string,
  { owner?: CleanupOwner; promise: Promise<EphemeralVmRuntimeRecord> }
>()

/** Hold ownership through destroy and connection retirement. */
export function cleanupOwnedEphemeralVmRuntime(
  store: Store,
  userDataPath: string,
  runtimeId: string,
  owner?: CleanupOwner
): Promise<EphemeralVmRuntimeRecord> {
  const key = `${userDataPath}\0${runtimeId}`
  const existing = ownedCleanups.get(key)
  if (existing) {
    if (
      existing.owner?.workspaceId !== owner?.workspaceId ||
      existing.owner?.pairingRevision !== owner?.pairingRevision
    ) {
      return Promise.reject(new Error('VM cleanup is already checking a different owner.'))
    }
    return existing.promise
  }
  const promise = cleanupOwnedEphemeralVmRuntimeOnce(store, userDataPath, runtimeId, owner).finally(
    () => ownedCleanups.delete(key)
  )
  ownedCleanups.set(key, { owner, promise })
  return promise
}

async function cleanupOwnedEphemeralVmRuntimeOnce(
  store: Store,
  userDataPath: string,
  runtimeId: string,
  owner?: CleanupOwner
): Promise<EphemeralVmRuntimeRecord> {
  const readRuntime = async () => {
    const current = (await listEphemeralVmRuntimesCachedAsync(userDataPath)).find(
      (entry) => entry.id === runtimeId
    )
    if (owner && (current?.workspaceId ?? null) !== owner.workspaceId) {
      throw new Error('VM workspace ownership changed before cleanup.')
    }
    return current
  }
  const runtime = await readRuntime()
  if (!runtime) {
    throw new Error(`Unknown ephemeral VM runtime: ${runtimeId}`)
  }
  const workspaceId = runtime.workspaceId ?? null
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
      } else if (latest?.status === 'cleanup_pending') {
        throw error
      } else if (latest?.status === 'provisioning' && isEphemeralVmProvisionLive(latest.id)) {
        throw new Error(`Ephemeral VM runtime is still provisioning: ${latest.id}`)
      } else {
        return writeEphemeralVmRuntimeStatus(
          userDataPath,
          runtime.id,
          {
            status: 'cleanup_failed',
            cleanupStatus: 'failed',
            cleanupLastAttemptAt: Date.now(),
            cleanupLastError: ephemeralVmFailureFromError(error)
          },
          { status: latest?.status ?? runtime.status, workspaceId }
        )
      }
    }
    if (resolved) {
      result = await cleanupEphemeralVmRuntime({
        userDataPath,
        repoPath: resolved.repoPath,
        recipe: resolved.recipe,
        runtimeId: runtime.id,
        expectedWorkspaceId: workspaceId
      })
    }
  }
  if (!result) {
    return runtime
  }
  const revision = owner?.pairingRevision
  if (result.ok && revision !== null) {
    try {
      await releaseOwnedEphemeralVmRuntimeEnvironments(
        store,
        userDataPath,
        result.runtime,
        revision
      )
    } catch (error) {
      // The target ID may be the only durable handle for the managed environment.
      return writeEphemeralVmRuntimeStatus(
        userDataPath,
        runtimeId,
        { status: 'cleanup_failed', cleanupLastError: ephemeralVmFailureFromError(error) },
        { status: result.runtime.status, workspaceId }
      )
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
