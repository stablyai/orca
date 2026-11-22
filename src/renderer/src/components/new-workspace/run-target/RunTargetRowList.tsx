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
  orcaCloudSetupAfterStart = false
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
}): React.JSX.Element {
  return (
    <>
      {rows.map((row) => {
        if (row.kind === 'add-host') {
          return null
        }
        const armed = armedKey === row.key
        const optionId = optionIdFor(row.key)
        if (row.kind === 'host') {
          const { option } = row
          const select = () => onSelectHost(option)
          return (
            <RunTargetRow
              key={row.key}
              icon={option.icon ?? <HostRowIcon hostId={option.hostId} />}
              label={option.label}
              detail={option.detailTitle ? '' : option.detail}
              // No raw paths in the menu: the short detail, with the full one on hover.
              detailNode={
                option.detailTitle ? (
                  <span title={option.detailTitle}>{option.detail}</span>
                ) : undefined
              }
              description={option.description}
              armed={armed}
              current={option.id === selectedHostId}
              dimmed={!option.available}
              disabled={!option.onSelect && !option.trailing}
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
