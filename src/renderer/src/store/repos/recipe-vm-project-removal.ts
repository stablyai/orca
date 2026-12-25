import {
  isRuntimeOwnedSshTargetId,
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId,
  toSshExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { EphemeralVmRuntimeRecord } from '../../../../shared/remote-runtime/ephemeral-vm-store/ephemeral-vm-runtimes'
import type { AppState } from '../types'
import { cleanupEphemeralVmRuntimesForDeleted } from '@/runtime/ephemeral-vm/ephemeral-vm-runtime-cleanup'
import { getRecipeVmSshTargetForHost } from '@/runtime/ephemeral-vm/recipe-vm-managed-host'
import { ephemeralVmCleanupErrorText } from '@/runtime/ephemeral-vm/ephemeral-vm-error-copy'
import { refreshRuntimeEnvironmentCatalog } from '@/runtime/rpc/environment-revisions/runtime-environment-pairing-refresh'
import { captureRuntimeTargetPairing } from '@/runtime/rpc/environment-revisions/runtime-target-pairing'
import { ipcOrRuntimeTargetForHostId } from '@/runtime/rpc/targets/runtime-client-target'
import {
  isShortcutRootCleanupOwner,
  requiresShortcutRootCleanup
} from '../../../../shared/remote-runtime/ephemeral-vm-store/ephemeral-vm-workspace-owner'
import { RecipeWorkspaceRemovalError } from '../../../../shared/remote-runtime/ephemeral-vm-recipes/recipe-host-removal'
import { selectWorktreesByRepo } from '../workspaces/catalog/workspace-record-fields'

type RecipeVmRemovalTargets = {
  knownServerTarget: string | null
  directTarget: string | null
  rootWorkspaceId?: string
}

/** Return null when removing this project on this host leaves no recipe VM to destroy. */
export function getRecipeVmRemovalTargets(
  state: Pick<AppState, 'runtimeEnvironments' | 'worktreesByRepo'>,
  ownerRepo: Pick<Repo, 'id' | 'connectionId'>,
  ownerHostId: ExecutionHostId
): RecipeVmRemovalTargets | null {
  const knownServerTarget = getRecipeVmSshTargetForHost(state.runtimeEnvironments, ownerHostId)
  const rootWorkspaceId = (selectWorktreesByRepo(state)[ownerRepo.id] ?? []).find(
    (worktree) =>
      (worktree.hostId ?? LOCAL_EXECUTION_HOST_ID) === ownerHostId &&
      worktree.ephemeralVmCheckoutMode === 'provisioned-root'
  )?.id
  const directTarget =
    ownerRepo.connectionId && isRuntimeOwnedSshTargetId(ownerRepo.connectionId)
      ? ownerRepo.connectionId
      : null
  if (!knownServerTarget && !rootWorkspaceId && !directTarget) {
    return null
  }
  return { knownServerTarget, directTarget, rootWorkspaceId }
}

/** Destroy backing recipe VM before project removal to prevent leaks. Return false synchronously without a VM; resolve true if VM destruction also removed the owning managed server/catalog. */
export function destroyRecipeVmBeforeProjectRemoval(
  state: Pick<AppState, 'runtimeEnvironments' | 'worktreesByRepo'>,
  ownerRepo: Pick<Repo, 'id' | 'connectionId'>,
  ownerHostId: ExecutionHostId,
  workspaceIds: string[],
  confirmedVmRuntimeId?: string
): Promise<boolean> | false {
  const targets = getRecipeVmRemovalTargets(state, ownerRepo, ownerHostId)
  if (!targets && !confirmedVmRuntimeId) {
    return false
  }
  return destroyRecipeVm(ownerHostId, workspaceIds, targets, confirmedVmRuntimeId)
}

export async function findDestructibleProjectVm(
  ownerHostId: ExecutionHostId,
  rootWorkspaceId?: string,
  fallbackTarget?: string
) {
  const runtimes = await window.api.ephemeralVm.listRuntimes()
  const matchesHost = (runtime: EphemeralVmRuntimeRecord) =>
    (runtime.runtimeEnvironmentId &&
      toRuntimeExecutionHostId(runtime.runtimeEnvironmentId) === ownerHostId) ||
    (runtime.sshTargetId && toSshExecutionHostId(runtime.sshTargetId) === ownerHostId)
  const matches = runtimes.filter(
    (runtime) => matchesHost(runtime) || (fallbackTarget && runtime.sshTargetId === fallbackTarget)
  )
  const owner = matches.find(requiresShortcutRootCleanup)
  if (owner && matches.length !== 1) {
    throw new Error(
      'Multiple environment recipes own this host. Resolve ownership before deleting.'
    )
  }
  if (
    owner &&
    (!isShortcutRootCleanupOwner(owner) ||
      !matchesHost(owner) ||
      owner.workspaceId !== rootWorkspaceId)
  ) {
    throw new Error('Delete the VM from its owning workspace after refreshing the workspace list.')
  }
  return owner
}

async function destroyRecipeVm(
  ownerHostId: ExecutionHostId,
  workspaceIds: string[],
  targets: RecipeVmRemovalTargets | null,
  confirmedVmRuntimeId?: string
): Promise<boolean> {
  const rootWorkspaceId = targets?.rootWorkspaceId
  const serverTarget =
    targets?.knownServerTarget ??
    // Why: the renderer's catalog may predate the server the VM's first connect deployed.
    (ownerHostId.startsWith('runtime:')
      ? getRecipeVmSshTargetForHost(await window.api.runtimeEnvironments.list(), ownerHostId)
      : null)
  const targetId = serverTarget ?? targets?.directTarget
  if (targets || confirmedVmRuntimeId) {
    const target = ipcOrRuntimeTargetForHostId(ownerHostId)
    const pairing = target?.kind === 'environment' ? captureRuntimeTargetPairing(target) : null
    const owner = await findDestructibleProjectVm(
      ownerHostId,
      rootWorkspaceId,
      targetId ?? undefined
    )
    if (owner && rootWorkspaceId) {
      if (confirmedVmRuntimeId !== owner.id) {
        throw new Error('Confirm VM deletion from the workspace before removing its project.')
      }
      pairing?.assertCurrent()
      const cleaned = await window.api.ephemeralVm.cleanup({
        runtimeId: owner.id,
        owner: { workspaceId: rootWorkspaceId, pairingRevision: pairing?.revision ?? null },
        deletion: { workspaceId: rootWorkspaceId, shortcutRoot: true }
      })
      if (cleaned.status !== 'cleaned' || cleaned.cleanupStatus !== 'succeeded') {
        throw new RecipeWorkspaceRemovalError(
          'recipe_host_destroy_failed',
          ephemeralVmCleanupErrorText(cleaned) ?? `VM ${owner.id} was not destroyed.`,
          { runtimeId: owner.id }
        )
      }
      await refreshRuntimeEnvironmentCatalog()
      return owner.runtimeEnvironmentId !== undefined
    }
    if (confirmedVmRuntimeId) {
      throw new Error('VM ownership changed. Reopen the deletion dialog and try again.')
    }
  }
  if (!targetId) {
    return false
  }
  // Why host-scoped: another VM's server can publish the same raw workspace id.
  const cleanup = await cleanupEphemeralVmRuntimesForDeleted({
    hostScopedWorkspaces: workspaceIds.map((workspaceId) => ({
      workspaceId,
      executionHostId: ownerHostId
    })),
    runtimeOwnedSshTargetIds: [targetId]
  })
  if (cleanup.retainedSshTargetIds.includes(targetId)) {
    throw new Error('The cloud VM could not be destroyed. Retry cleanup before removing it.')
  }
  return serverTarget !== null
}
