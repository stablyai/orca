import React from 'react'
import { HostRowIcon } from '../../host-picker/host-row-icon'
import { RunTargetRow } from './RunTargetComboboxRow'
import { RecipesSubmenuRow, type RunTargetSubmenuArm } from './RunTargetSubmenus'
import { RunTargetOrcaCloudRow } from '../RunTargetOrcaCloudRow'
import type { OrcaCloudRunTargetAccess } from '../orca-cloud-run-target-access'
import type {
  EphemeralVmRecipeOption,
  RunTargetHostOption,
  RunTargetRowModel
} from './run-target-options'

/** The scrolling rows of the run-target picker; Add host is pinned below them. */
export default function RunTargetRowList({
  rows,
  armedKey,
  optionIdFor,
  selectedHostId,
  selectedRecipeId,
  matchedRecipes,
  recipesOpen,
  inSubmenu,
  recipesSubmenuArm,
  orcaCloudAccess,
  orcaCloudPending,
  onArm,
  onRecipesOpenChange,
  onSelectHost,
  onSelectRecipe,
  onSelectOrcaCloud,
  onOrcaCloudBlockedAction,
  orcaCloudSetupAfterStart = false,
  orcaCloudUnavailableReason = null
}: {
  rows: readonly RunTargetRowModel[]
  armedKey: string | null
  optionIdFor: (key: string) => string
  selectedHostId: string | null
  selectedRecipeId: string | null
  matchedRecipes: readonly EphemeralVmRecipeOption[]
  recipesOpen: boolean
  /** Keyboard focus is inside an open submenu. */
  inSubmenu: boolean
  recipesSubmenuArm: RunTargetSubmenuArm
  orcaCloudAccess: OrcaCloudRunTargetAccess
  orcaCloudPending: boolean
  onArm: (key: string, submenu: 'recipes' | null) => void
  onRecipesOpenChange: (open: boolean) => void
  onSelectHost: (option: RunTargetHostOption) => void
  onSelectRecipe: (recipeId: string) => void
  onSelectOrcaCloud: (recipe: EphemeralVmRecipeOption | null) => void
  /** Plans or billing, for an account that cannot start a sandbox. */
  onOrcaCloudBlockedAction: () => void
  /** Picking Orca Cloud just picks it; setup comes after Start, so the row offers no fixes. */
  orcaCloudSetupAfterStart?: boolean
  /** Orca Cloud can't run this project; the row shows why and isn't pickable. */
  orcaCloudUnavailableReason?: string | null
}): React.JSX.Element {
  const labelCounts = new Map<string, number>()
  for (const row of rows) {
    if (row.kind === 'host') {
      labelCounts.set(row.option.label, (labelCounts.get(row.option.label) ?? 0) + 1)
    }
  }

  return (
    <>
      {rows.map((row) => {
        if (row.kind === 'add-host' || row.kind === 'manage-hosts') {
          return null
        }
        const armed = armedKey === row.key
        const optionId = optionIdFor(row.key)
        if (row.kind === 'host') {
          const { option } = row
          const select = () => onSelectHost(option)
          const stacked = (labelCounts.get(option.label) ?? 0) > 1
          // No raw paths in the menu: a stacked row shows the short detail with the full one on hover;
          // a compact row shows the full detail in its cursor tooltip.
          const shortDetail = stacked && option.detailTitle
          return (
            <RunTargetRow
              key={row.key}
              icon={option.icon ?? <HostRowIcon hostId={option.hostId} />}
              label={option.label}
              detail={shortDetail ? '' : (option.detailTitle ?? option.detail)}
              detailNode={
                shortDetail ? <span title={option.detailTitle}>{option.detail}</span> : undefined
              }
              description={option.description}
              armed={armed}
              current={option.id === selectedHostId}
              dimmed={!option.available}
              disabled={!option.onSelect && !option.trailing}
              stacked={stacked}
              optionId={optionId}
              onArm={() => onArm(row.key, null)}
              onCommit={select}
              trailing={option.trailing?.(select, armed)}
            />
          )
        }
        if (row.kind === 'orca-cloud') {
          return (
            <RunTargetOrcaCloudRow
              key={row.key}
              recipe={row.recipe}
              access={orcaCloudAccess}
              pending={orcaCloudPending}
              armed={armed}
              current={row.recipe !== null && row.recipe.id === selectedRecipeId}
              optionId={optionId}
              onArm={() => onArm(row.key, null)}
              onSelect={() => onSelectOrcaCloud(row.recipe)}
              onBlockedAction={onOrcaCloudBlockedAction}
              setupAfterStart={orcaCloudSetupAfterStart}
              unavailableReason={orcaCloudUnavailableReason}
            />
          )
        }
        return (
          <RecipesSubmenuRow
            key={row.key}
            open={recipesOpen}
            armedInSubmenu={inSubmenu && recipesOpen}
            onOpenChange={onRecipesOpenChange}
            armed={armed}
            optionId={optionId}
            recipes={matchedRecipes}
            selectedRecipeId={selectedRecipeId}
            submenuArm={recipesSubmenuArm}
            onArm={() => onArm(row.key, 'recipes')}
            onSelectRecipe={onSelectRecipe}
          />
        )
      })}
    </>
  )
}
