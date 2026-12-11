// The Computer list's Orca Cloud row for New bot, drawn by the run-target list's own Orca Cloud row
// (billing and sign-in states included). Picking a computer clears it.
import type { CloudBotPlacement } from './cloud-bot-placement'
import { CLOUD_BOT_PLACEMENT_ROW } from './cloud-bot-placement'
import type { EphemeralVmRecipeOption } from '@/components/new-workspace/run-target/run-target-options'

export function cloudBotComputerPickerProps(cloud: CloudBotPlacement | undefined): {
  recipes?: readonly EphemeralVmRecipeOption[]
  recipeValue?: string | null
  onRecipeChange?: (recipeId: string | null) => void
  orcaCloudUnavailableReason?: string | null
} {
  if (!cloud?.offered) {
    return {}
  }
  return {
    recipes: [CLOUD_BOT_PLACEMENT_ROW],
    recipeValue: cloud.selected ? CLOUD_BOT_PLACEMENT_ROW.id : null,
    onRecipeChange: (recipeId) => cloud.setSelected(recipeId === CLOUD_BOT_PLACEMENT_ROW.id),
    orcaCloudUnavailableReason: cloud.unavailableReason ?? null
  }
}
