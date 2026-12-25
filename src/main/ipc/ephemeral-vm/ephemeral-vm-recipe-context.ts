import type { Store } from '../../persistence/loading-store/store'
import {
  isWorkspaceRecipeApproved,
  resolveApprovedWorkspaceRecipe
} from '../../ephemeral-vm/provider-workspace-recipe'
import { hashOrcaHookContent } from '../../../shared/hashing/orca-hook-content-hash'
import { getVmRecipeTrustContent } from '../../../shared/workspace-setup/hooks/vm-recipe-trust-content'
import { toEphemeralVmRuntimeRecipeSnapshot } from '../../../shared/remote-runtime/ephemeral-vm-recipes/ephemeral-vm-recipe-timeouts'
import { mutateEphemeralVmRuntime } from '../../../shared/remote-runtime/ephemeral-vm-store/ephemeral-vm-runtime-store-mutations'
import { loadHooksAsync } from '../../workspace-hooks/hooks'
import { mapWithConcurrency } from '../../../shared/concurrency/map-with-concurrency'
import type { OrcaHooks, OrcaVmRecipe } from '../../../shared/workspace-setup/orca-yaml-hook-types'
import type { EphemeralVmRecipeDoctorResult } from '../../../shared/remote-runtime/ephemeral-vm-recipes/ephemeral-vm-recipes'
import { listEphemeralVmRuntimesCachedAsync } from '../../../shared/remote-runtime/ephemeral-vm-store/ephemeral-vm-runtime-store-async'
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

export async function getRuntimeRecipeContext(
  store: Store,
  userDataPath: string,
  runtimeId: string
): Promise<{
  runtime: EphemeralVmRuntimeRecord
  repoPath: string
  recipe: OrcaVmRecipe
}> {
  let runtime = (await listEphemeralVmRuntimesCachedAsync(userDataPath)).find(
    (entry) => entry.id === runtimeId
  )
  if (!runtime) {
    throw new EphemeralVmFailureError(ephemeralVmFailure('runtimeNotFound', { runtimeId }))
  }
  const repo = runtime.repoId ? getRecipeRepo(store, runtime.repoId) : null
  let repoPath = repo?.ok ? repo.repo.path : undefined
  let hooks: OrcaHooks | null = null
  if (!repoPath && runtime.repoPath && runtime.recipe) {
    const saved = runtime.recipe
    hooks = await loadHooksAsync(runtime.repoPath)
    if (
      hooks?.environmentRecipes?.some(
        (entry) => entry.id === saved.id && entry.create === saved.create
      )
    ) {
      repoPath = runtime.repoPath
    }
  }
  if (!repoPath) {
    throw new EphemeralVmFailureError(
      repo && !repo.ok ? repo.failure : ephemeralVmFailure('runtimeRepoMissing', { runtimeId })
    )
  }
  const recipe =
    runtime.recipe ??
    (repo?.ok
      ? (
          await resolveApprovedWorkspaceRecipe(
            store,
            repo.repo,
            { kind: 'recipe', id: runtime.recipeId },
            () => null
          )
        )?.recipe
      : undefined)
  if (!recipe) {
    throw new EphemeralVmFailureError(
      ephemeralVmFailure('recipeNotFound', { recipeId: runtime.recipeId })
    )
  }
  if (!runtime.recipe) {
    return { runtime, repoPath, recipe }
  }
  let timeoutFallback: OrcaVmRecipe['timeoutSeconds']
  if (!runtime.recipeExecutionOptions) {
    if (repo?.ok) {
      hooks = await loadHooksAsync(repoPath)
    }
    const matching = hooks?.environmentRecipes?.find(
      (entry) =>
        entry.id === recipe.id &&
        entry.create === recipe.create &&
        entry.suspend === recipe.suspend &&
        entry.resume === recipe.resume &&
        entry.destroy === recipe.destroy &&
        Boolean(entry.destroyDisabled) === Boolean(recipe.destroyDisabled)
    )
    timeoutFallback = matching?.timeoutSeconds
    if (
      matching &&
      repo?.ok &&
      isWorkspaceRecipeApproved(
        store,
        repo.repo.id,
        hashOrcaHookContent(getVmRecipeTrustContent(hooks))
      )
    ) {
      const migrated = await mutateEphemeralVmRuntime(userDataPath, {
        kind: 'recoverRecipeOptions',
        runtimeId,
        createdAt: runtime.createdAt,
        options: toEphemeralVmRuntimeRecipeSnapshot(matching).recipeExecutionOptions
      })
      if (!migrated) {
        throw new Error(
          `Ephemeral VM runtime changed before recovering recipe settings: ${runtimeId}`
        )
      }
      runtime = migrated
    }
  }
  const options = runtime.recipeExecutionOptions
  return {
    runtime,
    repoPath,
    recipe: {
      ...recipe,
      passEnv: options ? (options.passEnv ?? undefined) : [],
      timeoutSeconds: options ? options.timeoutSeconds : timeoutFallback
    }
  }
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
