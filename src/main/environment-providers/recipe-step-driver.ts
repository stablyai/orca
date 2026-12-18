import {
  DEFAULT_OPENSHELL_SETTINGS,
  isOpenShellRecipe,
  type OpenShellSettings
} from '../../shared/remote-runtime/openshell/openshell-recipe'
import type { OrcaVmRecipe } from '../../shared/workspace-setup/orca-yaml-hook-types'
import { OpenShellDriver } from './openshell/openshell-driver'
import { ShellRecipeDriver } from './shell-recipe-driver'

export type RecipeStepDriver = Pick<
  ShellRecipeDriver,
  'runCreate' | 'runSuspend' | 'runResume' | 'runDestroy'
> & {
  /** Data destroy needs that is known before create allocates anything; never throws. */
  prepareCreate?: (signal?: AbortSignal) => Promise<Record<string, string> | undefined>
}

/** Built-in recipes run in their own driver; everything else runs the recipe's shell steps.
 *  Only create reads `openShellSettings`; later steps use what create persisted. */
export function resolveRecipeStepDriver(
  recipe: OrcaVmRecipe,
  repoPath: string,
  openShellSettings: OpenShellSettings = DEFAULT_OPENSHELL_SETTINGS
): RecipeStepDriver {
  if (isOpenShellRecipe(recipe)) {
    return new OpenShellDriver(recipe, repoPath, openShellSettings)
  }
  return new ShellRecipeDriver(recipe, repoPath)
}
