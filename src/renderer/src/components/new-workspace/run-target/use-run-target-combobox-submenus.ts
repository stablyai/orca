// Run-on picker's nested lists (recipes, Add host, and the WSL distro list inside Add host), kept
// out of RunTargetCombobox so the picker stays within its size budget.
import { useCallback, useState } from 'react'
import { useWslHostsAcceptNewWork } from '@/runtime/hosts/wsl/use-wsl-hosts-enabled'
import { useRunTargetSubmenu } from '../use-run-target-submenu'
import type React from 'react'
import {
  getRecipeSubmenuItemKey,
  getRunTargetSubmenuItemKeys,
  RUN_TARGET_ADD_REMOTE_SERVER_ITEM,
  RUN_TARGET_ADD_SSH_HOST_ITEM,
  type EphemeralVmRecipeOption,
  type RunTargetSubmenu
} from './run-target-options'
import { RUN_TARGET_ADD_WSL_DISTRO_ITEM, type WslDistroListOpenedBy } from './RunTargetSubmenus'
import type { WslHostDistro } from '../../../../../shared/remote-runtime/wsl-hosts/wsl-host-types'

export function useRunTargetComboboxSubmenus(
  matchedRecipes: readonly EphemeralVmRecipeOption[],
  addHost: {
    onAddSshHost?: () => void
    onAddRemoteServer?: () => void
    onAddWslDistro?: (distro: WslHostDistro) => void
  }
): ReturnType<typeof useRunTargetSubmenu> & {
  wslOpenedBy: WslDistroListOpenedBy
  setWslOpenedBy: React.Dispatch<React.SetStateAction<WslDistroListOpenedBy>>
} {
  const wslAcceptsNewWork = useWslHostsAcceptNewWork()
  // Add host lists the WSL distro row first where WSL hosts take new work (see AddHostSubmenuRow).
  const offersWslDistro = Boolean(addHost.onAddWslDistro) && wslAcceptsNewWork
  const hasAddSshHost = Boolean(addHost.onAddSshHost)
  const hasAddRemoteServer = Boolean(addHost.onAddRemoteServer)
  const submenuItemKeys = useCallback(
    (which: RunTargetSubmenu): string[] => {
      const keys = getRunTargetSubmenuItemKeys(which, {
        matchedRecipes,
        hasAddSshHost,
        hasAddRemoteServer
      })
      return which === 'add-host' && offersWslDistro
        ? [RUN_TARGET_ADD_WSL_DISTRO_ITEM, ...keys]
        : keys
    },
    [hasAddRemoteServer, hasAddSshHost, matchedRecipes, offersWslDistro]
  )
  const submenus = useRunTargetSubmenu(submenuItemKeys)
  // The WSL distro list nests in Add host, so it closes whenever Add host does.
  const [wslOpenedBy, setWslOpenedBy] = useState<WslDistroListOpenedBy>(null)
  if (submenus.submenu !== 'add-host' && wslOpenedBy !== null) {
    setWslOpenedBy(null)
  }
  return { ...submenus, wslOpenedBy, setWslOpenedBy }
}

/** Enter on a submenu row: open the WSL distro list, start adding a host, or pick a recipe. */
export function commitRunTargetSubmenuItem(
  key: string,
  actions: {
    matchedRecipes: readonly EphemeralVmRecipeOption[]
    setWslOpenedBy: React.Dispatch<React.SetStateAction<WslDistroListOpenedBy>>
    addSshHost?: () => void
    addRemoteServer?: () => void
    selectRecipe: (recipeId: string) => void
  }
): void {
  if (key === RUN_TARGET_ADD_WSL_DISTRO_ITEM) {
    // Enter on "WSL distro" opens its list and moves focus into it, as ArrowRight does.
    actions.setWslOpenedBy('keyboard')
    return
  }
  if (key === RUN_TARGET_ADD_SSH_HOST_ITEM) {
    actions.addSshHost?.()
    return
  }
  if (key === RUN_TARGET_ADD_REMOTE_SERVER_ITEM) {
    actions.addRemoteServer?.()
    return
  }
  const recipe = actions.matchedRecipes.find(
    (candidate) => getRecipeSubmenuItemKey(candidate.id) === key
  )
  if (recipe) {
    actions.selectRecipe(recipe.id)
  }
}

/** The WSL distro list's keys, ahead of the picker's own: true when the key was handled. */
export function handleWslDistroListKeys(
  event: Pick<React.KeyboardEvent, 'key' | 'preventDefault'>,
  submenu: RunTargetSubmenu | null,
  armedItemKey: string | null,
  setWslOpenedBy: React.Dispatch<React.SetStateAction<WslDistroListOpenedBy>>
): boolean {
  if (submenu !== 'add-host') {
    return false
  }
  if (armedItemKey === RUN_TARGET_ADD_WSL_DISTRO_ITEM && event.key === 'ArrowRight') {
    event.preventDefault()
    setWslOpenedBy('keyboard')
    return true
  }
  // Arrowing to another Add host row leaves the WSL list, as moving the pointer off it does.
  if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
    setWslOpenedBy(null)
  }
  return false
}
