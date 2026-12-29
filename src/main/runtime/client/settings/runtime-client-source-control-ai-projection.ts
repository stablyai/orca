import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { normalizeSourceControlAiSettings } from '#shared/source-control/ai/settings/source-control-ai-settings'
import { SOURCE_CONTROL_LAUNCH_ACTION_IDS } from '#shared/source-control/ai/recipes/source-control-ai-actions'
import type { RuntimeClientSourceControlAi } from '#shared/rpc-contract/client-ui/client-settings-rpc-results'

export function projectSourceControlLaunchRecipes(
  settings: Partial<Pick<GlobalSettings, 'sourceControlAi' | 'commitMessageAi'>>
): RuntimeClientSourceControlAi {
  const { enabled, actions, prCreationDefaults } = normalizeSourceControlAiSettings(
    settings.sourceControlAi,
    settings.commitMessageAi
  )
  return {
    enabled,
    actions: Object.fromEntries(
      SOURCE_CONTROL_LAUNCH_ACTION_IDS.flatMap((actionId) => {
        const recipe = actions?.[actionId]
        return recipe ? [[actionId, recipe]] : []
      })
    ),
    prCreationDefaults
  }
}
