import {
  isRuntimeOwnedSshTargetId,
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import type { Repo } from '../../../../shared/repository/repo-types'
import { isContainerRuntime } from '#shared/container-host/container-host-types'
import { refreshRuntimeEnvironmentCatalog } from '@/runtime/rpc/environment-revisions/runtime-environment-pairing-refresh'
import type { AppState } from '../types'
import { cleanupEphemeralVmRuntimesForDeleted } from '@/runtime/ephemeral-vm/ephemeral-vm-runtime-cleanup'
import { getRecipeVmSshTargetForHost } from '@/runtime/ephemeral-vm/recipe-vm-managed-host'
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

/** False only when removal is known to leave every VM alone; a server not loaded yet can still turn out to be one. */
export function projectRemovalMayDestroyRecipeVm(
  state: Pick<AppState, 'runtimeEnvironments' | 'worktreesByRepo'>,
  ownerRepo: Pick<Repo, 'id' | 'connectionId'>,
  ownerHostId: ExecutionHostId
): boolean {
  if (getRecipeVmRemovalTargets(state, ownerRepo, ownerHostId)) {
    return true
  }
  const host = parseExecutionHostId(ownerHostId)
  if (host?.kind !== 'runtime') {
    return false
  }
  // Every listing has the project's own checkout; rows restored from a saved session never do.
  const worktreesLoaded = (selectWorktreesByRepo(state)[ownerRepo.id] ?? []).some(
    (worktree) => worktree.hostId === ownerHostId && worktree.isMainWorktree
  )
  return (
    !worktreesLoaded || !state.runtimeEnvironments.some((entry) => entry.id === host.environmentId)
  )
}

/** True when removing the project from this host deletes a container. */
export function projectRemovalDeletesContainer(
  containerEnvironmentIds: AppState['containerEnvironmentIds'],
  ownerHostId: ExecutionHostId | null
): boolean {
  const host = parseExecutionHostId(ownerHostId)
  return host?.kind === 'runtime' && containerEnvironmentIds.includes(host.environmentId)
}

/** Destroy backing recipe VM before project removal to prevent leaks. Return false synchronously without a VM; resolve true if VM destruction also removed the owning managed server/catalog. */
export function destroyRecipeVmBeforeProjectRemoval(
  state: Pick<AppState, 'runtimeEnvironments' | 'worktreesByRepo'>,
  ownerRepo: Pick<Repo, 'id' | 'connectionId'>,
  ownerHostId: ExecutionHostId,
  workspaceIds: string[]
): Promise<boolean> | false {
  const targets = getRecipeVmRemovalTargets(state, ownerRepo, ownerHostId)
  if (!targets) {
    const host = parseExecutionHostId(ownerHostId)
    if (host?.kind !== 'runtime') {
      return false
    }
    const environment = state.runtimeEnvironments.find((entry) => entry.id === host.environmentId)
    // Projects can show before the server list loads, so an unlisted server can be a container.
    const mayBeContainer = !environment || environment.source === 'ephemeral-vm'
    return mayBeContainer && destroyContainer(host.environmentId)
  }
  return destroyRecipeVm(ownerHostId, workspaceIds, targets.knownServerTarget, targets.directTarget)
}

/** A container belongs to one workspace, so nothing uses it after the removal of its project. */
async function destroyContainer(environmentId: string): Promise<boolean> {
  const container = (await window.api.ephemeralVm.listRuntimes()).find(
    (runtime) =>
      isContainerRuntime(runtime) &&
      runtime.runtimeEnvironmentId === environmentId &&
      runtime.cleanupStatus !== 'succeeded'
  )
  if (!container) {
    return false
  }
  const cleaned = await window.api.ephemeralVm.cleanup({ runtimeId: container.id })
  if (cleaned.cleanupStatus !== 'succeeded') {
    throw new Error(`The container could not be deleted. ${cleaned.cleanupLastError ?? ''}`.trim())
  }
  await refreshRuntimeEnvironmentCatalog()
  return true
}

async function destroyRecipeVm(
  ownerHostId: ExecutionHostId,
  workspaceIds: string[],
  knownServerTarget: string | null,
  directTarget: string | null
): Promise<boolean> {
  const serverTarget =
    knownServerTarget ??
    // Why: the renderer's catalog may predate the server the VM's first connect deployed.
    (ownerHostId.startsWith('runtime:')
      ? getRecipeVmSshTargetForHost(await window.api.runtimeEnvironments.list(), ownerHostId)
      : null)
  const targetId = serverTarget ?? directTarget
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
