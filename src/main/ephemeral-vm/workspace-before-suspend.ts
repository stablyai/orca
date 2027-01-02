import { listEphemeralVmRuntimesCachedAsync } from '#shared/remote-runtime/ephemeral-vm-store/ephemeral-vm-runtime-store-async'
import {
  hasEphemeralVmRecipeResult,
  type EphemeralVmProvisionedRuntimeRecord,
  type EphemeralVmRuntimeRecord
} from '#shared/remote-runtime/ephemeral-vm-store/ephemeral-vm-runtimes'
import {
  ephemeralVmFailureFromError,
  pickEphemeralVmFailureCode,
  type EphemeralVmFailure
} from '#shared/remote-runtime/ephemeral-vm-recipes/ephemeral-vm-failure-copy'
import type { Store } from '../persistence/loading-store/store'
import { ShellRecipeDriver } from '../environment-providers/shell-recipe-driver'
import { resolveRuntimeRecipeContextAsync } from './runtime-recipe-context'
import { getRegisteredSshState } from '../ssh/targets/ssh-target-registry'
import { getRemoteRuntimeSharedControlDiagnostics } from '../runtime/environments/connections/runtime-environment-request-connections'
import { isRuntimeEnvironmentContactLost } from '../runtime/environments/status/runtime-environment-contact-loss'
import { isRuntimeEnvironmentManuallyDisconnected } from '../runtime/environments/connectivity/runtime-environment-manual-disconnect'
import { isRecipeVmLostContact } from './recipe-vm-lost-contact'

export type WorkspaceBeforeSuspendResult =
  | { ok: true; skipped: boolean }
  | ({ ok: false; skipped: false } & EphemeralVmFailure)

function isPairedServerContactLost(environmentId: string): boolean {
  return (
    isRuntimeEnvironmentContactLost(environmentId) &&
    !isRuntimeEnvironmentManuallyDisconnected(environmentId) &&
    getRemoteRuntimeSharedControlDiagnostics(environmentId)?.state !== 'ready'
  )
}

function findActiveWorkspaceVmRuntime(
  runtimes: readonly EphemeralVmRuntimeRecord[],
  workspaceId: string
): (EphemeralVmProvisionedRuntimeRecord & { repoId: string }) | undefined {
  const runtime = runtimes.find(
    (entry): entry is EphemeralVmProvisionedRuntimeRecord =>
      entry.workspaceId === workspaceId &&
      hasEphemeralVmRecipeResult(entry) &&
      entry.status !== 'cleaned' &&
      entry.status !== 'cleanup_pending'
  )
  return runtime?.repoId ? { ...runtime, repoId: runtime.repoId } : undefined
}

export async function findWorkspaceVmEnvironmentIdAsync(
  userDataPath: string,
  workspaceId: string
): Promise<string | undefined> {
  const runtimes = await listEphemeralVmRuntimesCachedAsync(userDataPath)
  return findActiveWorkspaceVmRuntime(runtimes, workspaceId)?.runtimeEnvironmentId
}

/** Runs the recipe's optional beforeSuspend preflight strictly before Sleep stops anything. */
export async function beforeSuspendEphemeralVmWorkspace(
  store: Store,
  userDataPath: string,
  workspaceId: string
): Promise<WorkspaceBeforeSuspendResult> {
  const readRuntime = async () =>
    findActiveWorkspaceVmRuntime(
      await listEphemeralVmRuntimesCachedAsync(userDataPath),
      workspaceId
    )
  const runtime = await readRuntime()
  if (!runtime || runtime.status === 'suspended' || runtime.status === 'cleanup_failed') {
    return { ok: true, skipped: true }
  }
  // Preserve lost-contact sleep: never hang probing a VM whose host Orca already gave up reaching.
  if (
    isRecipeVmLostContact(runtime, {
      readSshStatus: (targetId) => getRegisteredSshState(targetId)?.status,
      isServerContactLost: isPairedServerContactLost
    })
  ) {
    return { ok: true, skipped: true }
  }

  let recipeContext: Awaited<ReturnType<typeof resolveRuntimeRecipeContextAsync>>
  try {
    recipeContext = await resolveRuntimeRecipeContextAsync(store, runtime)
  } catch (error) {
    return { ok: false, skipped: false, ...ephemeralVmFailureFromError(error) }
  }

  const latest = await readRuntime()
  if (!latest || latest.id !== runtime.id || latest.cleanupStatus === 'succeeded') {
    return { ok: true, skipped: true }
  }
  if (!recipeContext.recipe.beforeSuspend) {
    return { ok: true, skipped: true }
  }

  const result = await new ShellRecipeDriver(
    recipeContext.recipe,
    recipeContext.repoPath
  ).runBeforeSuspend({
    context: {
      instanceId: runtime.id,
      recipeId: runtime.recipeId,
      projectId: runtime.projectId,
      workspaceId: runtime.workspaceId,
      workspaceName: runtime.workspaceName,
      repoPath: recipeContext.repoPath
    },
    recipeResult: runtime.recipeResult
  })

  if (!result.ok) {
    return {
      ok: false,
      skipped: false,
      error: result.error ?? 'Before-suspend check failed.',
      ...pickEphemeralVmFailureCode(result)
    }
  }
  return { ok: true, skipped: result.skipped }
}
