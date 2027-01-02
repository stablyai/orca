import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import type { WorktreeRemove } from '#shared/rpc-contract/workspaces/worktree-params'
import {
  listEphemeralVmRuntimes,
  updateEphemeralVmRuntimeStatus
} from '#shared/remote-runtime/ephemeral-vm-store/ephemeral-vm-runtime-store'
import { listEphemeralVmRuntimesAsync } from '#shared/remote-runtime/ephemeral-vm-store/ephemeral-vm-runtime-store-async'
import {
  findEphemeralVmWorkspaceOwner,
  isProvisionedRootRuntime,
  needsVmForCommitRecovery
} from '#shared/remote-runtime/ephemeral-vm-store/ephemeral-vm-workspace-owner'
import type { EphemeralVmRuntimeRecord } from '#shared/remote-runtime/ephemeral-vm-store/ephemeral-vm-runtimes'
import type { RuntimeRpcResponse } from '#shared/remote-runtime/rpc/runtime-rpc-envelope'
import {
  RecipeWorkspaceRemovalError,
  type RecipeEnvironmentDescription,
  type RecipeHostRemovalState
} from '#shared/remote-runtime/ephemeral-vm-recipes/recipe-host-removal'
import { toRuntimeExecutionHostId } from '#shared/execution-host/execution-host'
import { findVmKeptAfterDeletion, type CallVmEnvironment } from './remaining-vm-workspaces'
import { trackRelayedRemoval } from './relayed-workspace-removal'

export type RecipeWorkspaceRemoveParams = z.infer<typeof WorktreeRemove>

export type RecipeWorkspaceRemoval = Record<string, unknown> & {
  removed: boolean
  replacementCheckoutAtPath?: true
  replacementCheckoutUnconfirmed?: true
  host: { runtimeId: string; state: RecipeHostRemovalState }
}

// An accepted background removal answers { removed: false, removing: true }.
const Removed = lazyZodSchema(() =>
  z
    .object({
      removed: z.boolean().optional(),
      removing: z.boolean().optional(),
      replacementCheckoutAtPath: z.boolean().optional(),
      // Any shape parses; only a literal true is forwarded, so a malformed qualifier never fails removal.
      replacementCheckoutUnconfirmed: z.unknown().optional()
    })
    .passthrough()
)

function findRecipeRemovalOwner(
  runtimes: readonly EphemeralVmRuntimeRecord[],
  params: { worktree: string; hostId?: string }
): EphemeralVmRuntimeRecord | undefined {
  if (!params.hostId || !params.worktree.startsWith('id:')) {
    return undefined
  }
  const owner = findEphemeralVmWorkspaceOwner(runtimes, params.worktree.slice(3), params.hostId)
  // Without a serving Orca host there is nobody to ask for Git removal; SSH-only workspaces keep the ordinary path.
  return owner?.runtimeEnvironmentId ? owner : undefined
}

export function recipeWorkspaceRemovalRouting(userDataPath: () => string) {
  return {
    owns: (params: RecipeWorkspaceRemoveParams) =>
      params.destroyHost === true &&
      findRecipeRemovalOwner(listEphemeralVmRuntimes(userDataPath()), params) !== undefined,
    // A relayed sibling can leave an unreferenced commit on the owner's disk.
    trackRelayed: (environmentId: string, sshTargetId?: string) =>
      trackRelayedRemoval(userDataPath(), environmentId, sshTargetId, (path, matches) => {
        for (const runtime of listEphemeralVmRuntimes(path)) {
          if (
            matches(runtime) &&
            !runtime.keepForCommitRecovery &&
            !isProvisionedRootRuntime(runtime) &&
            runtime.status !== 'cleaned' &&
            runtime.cleanupStatus !== 'succeeded'
          ) {
            updateEphemeralVmRuntimeStatus(path, runtime.id, { keepForCommitRecovery: true })
          }
        }
      })
  }
}

function recipeDestroys(runtime: EphemeralVmRuntimeRecord): boolean {
  if (runtime.cleanupDisabled === true || runtime.recipe?.destroyDisabled === true) {
    return false
  }
  // Older records carry no recipe snapshot; the destroy then reads orca.yaml, so assume it has one.
  return runtime.recipe ? Boolean(runtime.recipe.destroy) : true
}

/** Pure projection of recipe environments for one host from cached runtime records. */
export function describeRecipeWorkspaceEnvironmentsFromRuntimes(
  runtimes: readonly EphemeralVmRuntimeRecord[],
  hostId: string
): ReadonlyMap<string, RecipeEnvironmentDescription> {
  const described = new Map<string, RecipeEnvironmentDescription>()
  const matching = runtimes.filter(
    (runtime) =>
      runtime.workspaceId !== undefined &&
      runtime.runtimeEnvironmentId !== undefined &&
      runtime.status !== 'cleaned' &&
      toRuntimeExecutionHostId(runtime.runtimeEnvironmentId) === hostId
  )
  for (const runtime of matching) {
    const workspaceId = runtime.workspaceId ?? ''
    if (described.has(workspaceId)) {
      // Ambiguous ownership: name nothing, so the phone never asks for a destroy it can't name.
      described.set(workspaceId, { name: '', destroys: false })
      continue
    }
    described.set(workspaceId, {
      name: runtime.workspaceName ?? runtime.recipe?.name ?? runtime.recipeId,
      destroys: recipeDestroys(runtime)
    })
  }
  for (const [workspaceId, description] of described) {
    if (!description.name) {
      described.delete(workspaceId)
    }
  }
  return described
}

type CheckoutRemovalWait = { attempts: number; intervalMs: number }
const DEFAULT_CHECKOUT_REMOVAL_WAIT: CheckoutRemovalWait = { attempts: 60, intervalMs: 2_000 }

/** True once the environment positively says the workspace no longer exists. */
async function waitForCheckoutGone(
  ports: { call: CallVmEnvironment },
  environmentId: string,
  worktree: string,
  wait: CheckoutRemovalWait
): Promise<boolean> {
  for (let attempt = 0; attempt < wait.attempts; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, wait.intervalMs))
    const shown = await ports.call(environmentId, 'worktree.show', { worktree })
    if (!shown.ok && shown.error.code === 'selector_not_found') {
      return true
    }
  }
  return false
}

function rpcFailure(response: Extract<RuntimeRpcResponse<unknown>, { ok: false }>): Error {
  return new RecipeWorkspaceRemovalError(
    response.error.code,
    response.error.message,
    response.error.data
  )
}

/**
 * The provisioning host runs the destroy; the environment's own Orca still owns Git and process
 * teardown. Only a positive answer from the environment counts as removed, and the destroy runs
 * only once its last workspace is gone.
 */
export async function removeRecipeWorkspace(
  userDataPath: string,
  params: RecipeWorkspaceRemoveParams,
  ports: {
    call: CallVmEnvironment
    cleanup: (runtimeId: string) => Promise<EphemeralVmRuntimeRecord>
  },
  /** Orders the destroy behind the workspace's in-flight VM wake or suspend. */
  orderDestroy: <T>(destroy: () => Promise<T>) => Promise<T> = (destroy) => destroy(),
  waitForRemoval: CheckoutRemovalWait = DEFAULT_CHECKOUT_REMOVAL_WAIT
): Promise<RecipeWorkspaceRemoval> {
  const runtime = findRecipeRemovalOwner(await listEphemeralVmRuntimesAsync(userDataPath), params)
  if (!runtime?.runtimeEnvironmentId) {
    throw new Error('Recipe workspace ownership changed. Refresh and try again.')
  }
  const environmentId = runtime.runtimeEnvironmentId
  const { destroyHost: _destroyHost, ...forwarded } = params
  let checkoutResult: Record<string, unknown> = {}
  // A provisioned root is the VM's primary checkout, protected from ordinary Git deletion.
  if (!isProvisionedRootRuntime(runtime)) {
    // The checkout lives on the environment's own Orca, which has to be awake to remove it.
    if (runtime.status === 'suspended') {
      throw new Error(
        "This workspace's environment is asleep. Open the workspace to wake it, then delete it again."
      )
    }
    const response = await ports.call(environmentId, 'worktree.rm', {
      ...forwarded,
      hostId: 'local',
      waitForBackgroundRemoval: true
    })
    // A missing checkout confirms removal but cannot tell us about an unreferenced commit.
    const alreadyGone = !response.ok && response.error.code === 'selector_not_found'
    if (!response.ok && !alreadyGone) {
      throw rpcFailure(response)
    }
    let hasFinalReply = false
    if (response.ok) {
      // The qualifier travels only as a literal alongside the kept gate, never through a spread.
      const { replacementCheckoutUnconfirmed, ...removed } = Removed.parse(response.result)
      if (removed.replacementCheckoutAtPath === true) {
        return {
          ...removed,
          removed: false,
          replacementCheckoutAtPath: true,
          ...(replacementCheckoutUnconfirmed === true
            ? { replacementCheckoutUnconfirmed: true as const }
            : {}),
          host: { runtimeId: runtime.id, state: 'kept' }
        }
      }
      // An older environment Orca answers on acceptance; wait for the checkout to disappear, since
      // afterwards the phone can no longer find the row to ask again.
      hasFinalReply = removed.removed === true && removed.removing !== true
      if (
        !hasFinalReply &&
        !(await waitForCheckoutGone(ports, environmentId, params.worktree, waitForRemoval))
      ) {
        throw new Error(
          'The checkout is still being removed. Its environment was not destroyed; destroy it from Settings > Cloud VMs in Orca once removal finishes.'
        )
      }
      checkoutResult = { ...removed, removed: true }
    }
    const kept = await findVmKeptAfterDeletion(
      userDataPath,
      runtime,
      {
        workspaceId: params.worktree.slice(3),
        keepForCommitRecovery: !hasFinalReply || needsVmForCommitRecovery(checkoutResult)
      },
      undefined,
      ports.call
    )
    if (kept) {
      if (kept.update) {
        updateEphemeralVmRuntimeStatus(userDataPath, runtime.id, kept.update)
      }
      return { ...checkoutResult, removed: true, host: { runtimeId: runtime.id, state: 'kept' } }
    }
  }
  const cleaned = await orderDestroy(() => ports.cleanup(runtime.id))
  if (cleaned.keepForCommitRecovery && cleaned.status !== 'cleaned') {
    return { ...checkoutResult, removed: true, host: { runtimeId: runtime.id, state: 'kept' } }
  }
  if (cleaned.status !== 'cleaned') {
    throw new RecipeWorkspaceRemovalError(
      'recipe_host_destroy_failed',
      `${cleaned.cleanupLastError ?? 'Environment destroy failed.'} The environment (runtime ${runtime.id}) may still be running; retry the cleanup from Settings > Cloud VMs in Orca.`,
      { runtimeId: runtime.id }
    )
  }
  return {
    ...checkoutResult,
    removed: true,
    host: {
      runtimeId: runtime.id,
      // A recipe without a destroy step is marked cleaned without running anything.
      state: cleaned.cleanupStatus === 'disabled' ? 'left-running' : 'destroyed'
    }
  }
}
