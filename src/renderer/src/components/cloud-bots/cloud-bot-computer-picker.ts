// The Computer list's Orca Cloud row for New bot, drawn by the run-target list's own Orca Cloud row
// (billing and sign-in states included). Picking a computer clears it.
import type { CloudBotPlacement } from './cloud-bot-placement'
import { CLOUD_BOT_PLACEMENT_ROW } from './cloud-bot-placement'
import type { EphemeralVmRecipeOption } from '@/components/new-workspace/run-target/run-target-options'
import type { OrcaCloudAvailability } from '../../../../shared/workspace-setup/orca-yaml-hook-types'

export function cloudBotComputerPickerProps(cloud: CloudBotPlacement | undefined): {
  recipes?: readonly EphemeralVmRecipeOption[]
  recipeValue?: string | null
  onRecipeChange?: (recipeId: string | null) => void
  orcaCloudUnavailableReason?: string | null
  orcaCloudAvailability?: OrcaCloudAvailability
  onSelectOrcaCloud?: () => void
} {
  if (!cloud?.offered) {
    // Signed out: Run on's own sign-in row (no recipe), whose pick or Sign in starts sign-in here
    // rather than through Run on's select-after-sign-in, which belongs to New worktree.
    return cloud?.signIn
      ? {
          orcaCloudAvailability: 'needs-sign-in',
          onSelectOrcaCloud: cloud.signIn,
          orcaCloudUnavailableReason: cloud.unavailableReason ?? null
        }
      : {}
  }
  return {
    recipes: [CLOUD_BOT_PLACEMENT_ROW],
    recipeValue: cloud.selected ? CLOUD_BOT_PLACEMENT_ROW.id : null,
    onRecipeChange: (recipeId) => cloud.setSelected(recipeId === CLOUD_BOT_PLACEMENT_ROW.id),
    orcaCloudUnavailableReason: cloud.unavailableReason ?? null
  }
}
