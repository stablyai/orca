import type { Store } from '../../persistence/loading-store/store'
import type { PluginService } from '../../plugins/plugin-service'
import { getApprovedPluginVmRecipes } from '../../plugins/contributions/plugin-approved-vm-recipes'
import { listOpenShellRecipes } from '../../../shared/remote-runtime/openshell/openshell-recipe'
import type { OrcaVmRecipe } from '../../../shared/workspace-setup/orca-yaml-hook-types'

/** Recipes every repo offers: built-ins enabled in Settings, then approved plugin recipes. */
export async function listGlobalVmRecipes(
  store: Store,
  pluginService?: PluginService
): Promise<OrcaVmRecipe[]> {
  return [
    ...listOpenShellRecipes(store.getSettings().openShell),
    ...(await getApprovedPluginVmRecipes(pluginService))
  ]
}
