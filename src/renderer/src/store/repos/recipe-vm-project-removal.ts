import {
  isRuntimeOwnedSshTargetId,
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId,
  toSshExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { AppState } from '../types'
import { getRecipeVmSshTargetForHost } from '@/runtime/ephemeral-vm/recipe-vm-managed-host'
import { ephemeralVmCleanupErrorText } from '@/runtime/ephemeral-vm/ephemeral-vm-error-copy'
import { refreshRuntimeEnvironmentCatalog } from '@/runtime/rpc/environment-revisions/runtime-environment-pairing-refresh'
import { captureRuntimeTargetPairing } from '@/runtime/rpc/environment-revisions/runtime-target-pairing'
import { ipcOrRuntimeTargetForHostId } from '@/runtime/rpc/targets/runtime-client-target'
import { isProvisionedRootRuntime } from '../../../../shared/remote-runtime/ephemeral-vm-store/ephemeral-vm-workspace-owner'
import { RecipeWorkspaceRemovalError } from '../../../../shared/remote-runtime/ephemeral-vm-recipes/recipe-host-removal'
import { selectWorktreesByRepo } from '../workspaces/catalog/workspace-record-fields'

type RecipeVmRemovalTargets = { knownServerTarget: string | null; directTarget: string | null }

/** Return null when removing this project on this host leaves no recipe VM to destroy. */
export function getRecipeVmRemovalTargets(
  state: Pick<AppState, 'runtimeEnvironments' | 'worktreesByRepo'>,
  ownerRepo: Pick<Repo, 'id' | 'connectionId'>,
  ownerHostId: ExecutionHostId
): RecipeVmRemovalTargets | null {
  const knownServerTarget = getRecipeVmSshTargetForHost(state.runtimeEnvironments, ownerHostId)
  const hasProvisionedRoot = (selectWorktreesByRepo(state)[ownerRepo.id] ?? []).some(
    (worktree) =>
      (worktree.hostId ?? LOCAL_EXECUTION_HOST_ID) === ownerHostId &&
      worktree.ephemeralVmCheckoutMode === 'provisioned-root'
  )
  const directTarget =
    ownerRepo.connectionId && isRuntimeOwnedSshTargetId(ownerRepo.connectionId)
      ? ownerRepo.connectionId
      : null
  if (!knownServerTarget && !hasProvisionedRoot && !directTarget) {
    return null
  }
  return { knownServerTarget, directTarget }
}

/** Destroy backing recipe VM before project removal to prevent leaks. Return false synchronously without a VM; resolve true if VM destruction also removed the owning managed server/catalog. */
export function destroyRecipeVmBeforeProjectRemoval(
  state: Pick<AppState, 'runtimeEnvironments' | 'worktreesByRepo'>,
  ownerRepo: Pick<Repo, 'id' | 'connectionId'>,
  ownerHostId: ExecutionHostId,
  workspaceIds: string[],
  confirmed: boolean
): Promise<boolean> | false {
  const targets = getRecipeVmRemovalTargets(state, ownerRepo, ownerHostId)
  if (!targets) {
    return false
  }
  return destroyRecipeVm(ownerHostId, workspaceIds, confirmed)
}

async function destroyRecipeVm(
  ownerHostId: ExecutionHostId,
  workspaceIds: string[],
  confirmed: boolean
): Promise<boolean> {
  if (!confirmed) {
    throw new Error('Confirm VM deletion from the workspace before removing its project.')
  }
  const target = ipcOrRuntimeTargetForHostId(ownerHostId)
  const pairing = target?.kind === 'environment' ? captureRuntimeTargetPairing(target) : null
  const runtimes = await window.api.ephemeralVm.listRuntimes()
  const matches = runtimes.filter(
    (runtime) =>
      (runtime.runtimeEnvironmentId &&
        toRuntimeExecutionHostId(runtime.runtimeEnvironmentId) === ownerHostId) ||
      (runtime.sshTargetId && toSshExecutionHostId(runtime.sshTargetId) === ownerHostId)
  )
  const [owner] = matches
  if (
    matches.length !== 1 ||
    !owner.workspaceId ||
    !workspaceIds.includes(owner.workspaceId) ||
    !isProvisionedRootRuntime(owner) ||
    owner.recipe?.checkoutMode !== 'provisioned-root' ||
    !owner.recipe?.destroy ||
    owner.cleanupDisabled ||
    owner.recipe.destroyDisabled
  ) {
    throw new Error('Orca could not verify an owned VM for this project. The VM was kept.')
  }
  if (workspaceIds.some((workspaceId) => workspaceId !== owner.workspaceId)) {
    throw new Error('This VM still has other workspaces. Remove them before deleting the VM.')
  }
  pairing?.assertCurrent()
  const cleaned = await window.api.ephemeralVm.cleanup({
    runtimeId: owner.id,
    owner: { workspaceId: owner.workspaceId, pairingRevision: pairing?.revision ?? null }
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
