import { getRepoExecutionHostId, isLocalExecutionHost } from '#shared/execution-host/execution-host'
import {
  EphemeralVmFailureError,
  ephemeralVmFailure
} from '#shared/remote-runtime/ephemeral-vm-recipes/ephemeral-vm-failure-copy'
import type { EphemeralVmRuntimeRecord } from '#shared/remote-runtime/ephemeral-vm-store/ephemeral-vm-runtimes'
import { isFolderRepo } from '#shared/repository/repo-kind'
import {
  canUseRepoWideTrust,
  isOrcaHookContentApproved
} from '#shared/workspace-setup/hooks/orca-hook-trust-entries'
import { getVmRecipeTrustContent } from '#shared/workspace-setup/hooks/orca-hook-vm-recipe-config'
import type { OrcaHooks, OrcaVmRecipe } from '#shared/workspace-setup/orca-yaml-hook-types'
import type { Store } from '../persistence/loading-store/store'
import { getCommittedStoreTrustedOrcaHooks } from '../runtime/client/mutate-trusted-orca-hooks'
import { hashOrcaHookTrustContent } from '../workspace-hooks/created-worktree-setup-trust'
import { loadHooksAsync } from '../workspace-hooks/hooks'

// Snapshots keep the original commands but omit timeouts and the environment allowlist.
function currentRecipeOptions({
  timeoutSeconds,
  passEnv
}: OrcaVmRecipe): Pick<OrcaVmRecipe, 'timeoutSeconds' | 'passEnv'> {
  return {
    ...(timeoutSeconds ? { timeoutSeconds } : {}),
    ...(passEnv ? { passEnv } : {})
  }
}

// Only adopt a newer beforeSuspend from orca.yaml when the user approved that vmRecipe content.
function isRepoVmRecipeApproved(
  store: Store,
  repoId: string,
  repoHooks: OrcaHooks | null
): boolean {
  const committedTrust = getCommittedStoreTrustedOrcaHooks(store)
  if (canUseRepoWideTrust(committedTrust, store.getRepos(), repoId)) {
    return true
  }
  const currentHash = hashOrcaHookTrustContent(getVmRecipeTrustContent(repoHooks))
  return isOrcaHookContentApproved(committedTrust, repoId, 'vmRecipe', currentHash)
}

function resolveLocalRecipeRepo(store: Store, repoId: string) {
  const repo = store.getRepo(repoId)
  if (!repo || isFolderRepo(repo)) {
    return { ok: false as const, failure: ephemeralVmFailure('repoNotFound', { repoId }) }
  }
  if (!isLocalExecutionHost(getRepoExecutionHostId(repo))) {
    return { ok: false as const, failure: ephemeralVmFailure('remoteRepoUnsupported') }
  }
  return { ok: true as const, repo }
}

export async function resolveRuntimeRecipeContextAsync(
  store: Store,
  runtime: EphemeralVmRuntimeRecord
): Promise<{
  runtime: EphemeralVmRuntimeRecord
  repoPath: string
  recipe: OrcaVmRecipe
}> {
  const repo = runtime.repoId ? resolveLocalRecipeRepo(store, runtime.repoId) : null
  if (!repo?.ok) {
    // Why: a re-added or removed repo must not strand the VM; the snapshot plus recorded checkout
    // path are everything destroy needs (stablyai/orca#17293). Only trust the path while it still
    // holds the same recipe, so a different checkout later placed there can't run its scripts.
    const fallback = runtime.recipe && runtime.repoPath ? runtime.recipe : null
    if (fallback && runtime.repoPath) {
      const sameRecipe = ((await loadHooksAsync(runtime.repoPath))?.environmentRecipes ?? []).find(
        (entry) => entry.id === fallback.id && entry.create === fallback.create
      )
      if (sameRecipe) {
        return {
          runtime,
          repoPath: runtime.repoPath,
          recipe: { ...fallback, ...currentRecipeOptions(sameRecipe) }
        }
      }
    }
    throw new EphemeralVmFailureError(
      repo ? repo.failure : ephemeralVmFailure('runtimeRepoMissing', { runtimeId: runtime.id })
    )
  }
  const repoHooks = await loadHooksAsync(repo.repo.path)
  const repoRecipe = (repoHooks?.environmentRecipes ?? []).find(
    (entry) => entry.id === runtime.recipeId
  )
  // A repo recipe shadowing a plugin with the same id must not impose its settings on the saved commands.
  const sameCreate = repoRecipe !== undefined && repoRecipe.create === runtime.recipe?.create
  const repoApproved =
    repoRecipe?.beforeSuspend !== undefined &&
    isRepoVmRecipeApproved(store, repo.repo.id, repoHooks)
  const adoptedBeforeSuspend =
    sameCreate && !runtime.recipe?.beforeSuspend && repoRecipe.beforeSuspend && repoApproved
      ? { beforeSuspend: repoRecipe.beforeSuspend }
      : {}
  const fromRepo = sameCreate
    ? { ...currentRecipeOptions(repoRecipe), ...adoptedBeforeSuspend }
    : {}
  // Legacy records without a recipe snapshot must not execute an unapproved beforeSuspend hook from orca.yaml.
  const legacyRepoRecipe =
    !runtime.recipe && repoRecipe
      ? repoRecipe.beforeSuspend && !repoApproved
        ? (({ beforeSuspend: _beforeSuspend, ...rest }) => rest)(repoRecipe)
        : repoRecipe
      : undefined
  const recipe = runtime.recipe ? { ...runtime.recipe, ...fromRepo } : legacyRepoRecipe
  if (!recipe) {
    throw new EphemeralVmFailureError(
      ephemeralVmFailure('recipeNotFound', { recipeId: runtime.recipeId })
    )
  }
  return { runtime, repoPath: repo.repo.path, recipe }
}
