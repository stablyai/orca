import type { OrcaVmRecipe } from '../../../shared/workspace-setup/orca-yaml-hook-types'
import type { PluginService } from '../plugin-service'
import { pluginApprovedRevision } from '../workers/worker-admission/plugin-resident-worker'
import type { PluginVmRecipeRegistration } from './plugin-vm-recipe-registry'

export function listLiveApprovedPluginVmRecipes(
  pluginService: PluginService | null | undefined
): readonly PluginVmRecipeRegistration[] {
  return (
    pluginService?.contentPacks.vmRecipes.list().filter((entry) => {
      const plugin = pluginService.findApprovedPlugin(entry.pluginKey)
      return plugin && pluginApprovedRevision(plugin) === entry.pluginRevision
    }) ?? []
  )
}

export async function getApprovedPluginVmRecipes(
  pluginService?: PluginService
): Promise<OrcaVmRecipe[]> {
  if (!pluginService) {
    return []
  }
  await pluginService.whenReady()
  return listLiveApprovedPluginVmRecipes(pluginService).map(({ recipe }) => recipe)
}
