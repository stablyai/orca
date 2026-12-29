import type { Store } from '../../persistence/loading-store/store'
import { findProject } from '../../runtime/project-context/project-runtime-context-resolver'
import { projectSecretEnvToDelete } from '../../credentials/project-secrets/project-runtime-secret-env'
import { loadHooksAsync } from '../../workspace-hooks/hooks'
import { mapWithConcurrency } from '../../../shared/concurrency/map-with-concurrency'
import type { OrcaHooks, OrcaVmRecipe } from '../../../shared/workspace-setup/orca-yaml-hook-types'
import type { EphemeralVmRecipeDoctorResult } from '../../../shared/remote-runtime/ephemeral-vm-recipes/ephemeral-vm-recipes'
import { listEphemeralVmRuntimes } from '../../../shared/remote-runtime/ephemeral-vm-store/ephemeral-vm-runtime-store'
import type { EphemeralVmRuntimeRecord } from '../../../shared/remote-runtime/ephemeral-vm-store/ephemeral-vm-runtimes'
import { isFolderRepo, isGitRepoKind } from '../../../shared/repository/repo-kind'
import {
  EphemeralVmFailureError,
  ephemeralVmFailure,
  type EphemeralVmFailure
} from '../../../shared/remote-runtime/ephemeral-vm-recipes/ephemeral-vm-failure-copy'

export type EphemeralVmRecipeListResult = {
  status: 'ok' | 'error'
  repoPath: string | null
  recipes: OrcaVmRecipe[]
  diagnostics: OrcaHooks['environmentRecipeDiagnostics']
  message?: string
  messageCode?: string
  messageParams?: Record<string, string | number>
}

export type EphemeralVmRecipeCatalogEntry = {
  repoId: string
  repoName: string
  repoPath: string
  recipes: OrcaVmRecipe[]
  diagnostics: OrcaHooks['environmentRecipeDiagnostics']
}

export type RecipeRepoResult =
  | { ok: true; repo: Exclude<ReturnType<Store['getRepo']>, null | undefined> }
  | {
      ok: false
      message: string
      failure: EphemeralVmFailure
      doctor: (recipeId: string) => EphemeralVmRecipeDoctorResult
    }

const RECIPE_CATALOG_READ_CONCURRENCY = 8

export async function listRecipes(
  store: Store,
  repoId: string,
  pluginRecipes: readonly OrcaVmRecipe[] = []
): Promise<EphemeralVmRecipeListResult> {
  const repo = store.getRepo(repoId)
  if (!repo || isFolderRepo(repo)) {
    return failedRecipeList(null, ephemeralVmFailure('repoNotFound', { repoId }))
  }
  if (repo.connectionId) {
    return failedRecipeList(repo.path, ephemeralVmFailure('remoteRepoUnsupported'))
  }
  const hooks = await loadHooksAsync(repo.path)
  return {
    status: 'ok',
    repoPath: repo.path,
    recipes: combineEphemeralVmRecipes(hooks?.environmentRecipes ?? [], pluginRecipes),
    diagnostics: hooks?.environmentRecipeDiagnostics ?? []
  }
}

export async function listRecipeCatalog(
  store: Store,
  pluginRecipes: readonly OrcaVmRecipe[] = []
): Promise<EphemeralVmRecipeCatalogEntry[]> {
  const localGitRepos = store
    .getRepos()
    .filter((repo) => isGitRepoKind(repo) && !isFolderRepo(repo) && !repo.connectionId)
  const entries = await mapWithConcurrency(
    localGitRepos,
    RECIPE_CATALOG_READ_CONCURRENCY,
    async (repo) => {
      const hooks = await loadHooksAsync(repo.path)
      return {
        repoId: repo.id,
        repoName: repo.displayName,
        repoPath: repo.path,
        recipes: combineEphemeralVmRecipes(hooks?.environmentRecipes ?? [], pluginRecipes),
        diagnostics: hooks?.environmentRecipeDiagnostics ?? []
      }
    }
  )
  return entries.filter((entry) => entry.recipes.length > 0 || entry.diagnostics.length > 0)
}

export function getRecipeRepo(store: Store, repoId: string): RecipeRepoResult {
  const repo = store.getRepo(repoId)
  if (!repo || isFolderRepo(repo)) {
    return failedRecipeRepo(null, ephemeralVmFailure('repoNotFound', { repoId }))
  }
  if (repo.connectionId) {
    return failedRecipeRepo(repo.path, ephemeralVmFailure('remoteRepoUnsupported'))
  }
  return { ok: true, repo }
}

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

export async function getRuntimeRecipeContext(
  store: Store,
  userDataPath: string,
  runtimeId: string
): Promise<{
  runtime: EphemeralVmRuntimeRecord
  repoPath: string
  recipe: OrcaVmRecipe
  envToDelete: readonly string[]
}> {
  const runtime = listEphemeralVmRuntimes(userDataPath).find((entry) => entry.id === runtimeId)
  if (!runtime) {
    throw new EphemeralVmFailureError(ephemeralVmFailure('runtimeNotFound', { runtimeId }))
  }
  const project = findProject(store, runtime)
  const envToDelete = projectSecretEnvToDelete(project?.config?.secretConnectors)
  const repo = runtime.repoId ? getRecipeRepo(store, runtime.repoId) : null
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
          envToDelete,
          repoPath: runtime.repoPath,
          recipe: { ...fallback, ...currentRecipeOptions(sameRecipe) }
        }
      }
    }
    throw new EphemeralVmFailureError(
      repo ? repo.failure : ephemeralVmFailure('runtimeRepoMissing', { runtimeId })
    )
  }
  const repoRecipe = ((await loadHooksAsync(repo.repo.path))?.environmentRecipes ?? []).find(
    (entry) => entry.id === runtime.recipeId
  )
  // A repo recipe shadowing a plugin with the same id must not impose its settings on the saved commands.
  const sameCreate = repoRecipe !== undefined && repoRecipe.create === runtime.recipe?.create
  const fromRepo = sameCreate ? currentRecipeOptions(repoRecipe) : {}
  const recipe = runtime.recipe ? { ...runtime.recipe, ...fromRepo } : repoRecipe
  if (!recipe) {
    throw new EphemeralVmFailureError(
      ephemeralVmFailure('recipeNotFound', { recipeId: runtime.recipeId })
    )
  }
  return { runtime, repoPath: repo.repo.path, recipe, envToDelete }
}

export type ResolvedRepoRecipe = {
  recipe: OrcaVmRecipe
  source: 'repo' | 'plugin'
  repoHooks: OrcaHooks | null
}

export async function resolveRecipeWithSourceForRepo(
  repoPath: string,
  recipeId: string,
  pluginRecipes: readonly OrcaVmRecipe[] = []
): Promise<ResolvedRepoRecipe | null> {
  const repoHooks = await loadHooksAsync(repoPath)
  const repoRecipe = (repoHooks?.environmentRecipes ?? []).find((recipe) => recipe.id === recipeId)
  if (repoRecipe) {
    return { recipe: repoRecipe, source: 'repo', repoHooks }
  }
  const pluginRecipe = pluginRecipes.find((recipe) => recipe.id === recipeId)
  return pluginRecipe ? { recipe: pluginRecipe, source: 'plugin', repoHooks } : null
}

/** Project-owned recipes are authoritative for their repository and shadow
 * same-id global plugin recipes without disabling the rest of the pack. */
export function combineEphemeralVmRecipes(
  repoRecipes: readonly OrcaVmRecipe[],
  pluginRecipes: readonly OrcaVmRecipe[]
): OrcaVmRecipe[] {
  const repoIds = new Set(repoRecipes.map((recipe) => recipe.id))
  return [...repoRecipes, ...pluginRecipes.filter((recipe) => !repoIds.has(recipe.id))]
}

function failedRecipeRepo(repoPath: string | null, failure: EphemeralVmFailure): RecipeRepoResult {
  const message = failure.error
  return {
    ok: false,
    message,
    failure,
    doctor: (recipeId) => ({
      recipeId,
      repoPath: repoPath ?? '',
      ok: false,
      checks: [
        {
          id: 'recipe.execution_target',
          status: 'fail',
          message,
          remediation: 'Use a local repo checkout for the recipe.'
        }
      ]
    })
  }
}

function failedRecipeList(
  repoPath: string | null,
  failure: EphemeralVmFailure
): EphemeralVmRecipeListResult {
  return {
    status: 'error',
    repoPath,
    recipes: [],
    diagnostics: [],
    message: failure.error,
    ...(failure.errorCode ? { messageCode: failure.errorCode } : {}),
    ...(failure.errorParams ? { messageParams: failure.errorParams } : {})
  }
}
