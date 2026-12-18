import { useMemo } from 'react'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../shared/workspace/identity/floating-workspace-id'
import { openPluginPanelTab } from '@/lib/plugins/panels/show-plugin-panel'
import { usePluginTabPanels } from '@/store/plugins/panel-tabs/plugin-tab-panels'
import { withPluginPanelMenuOptions } from './plugin-panel-menu-options'
import type { TabCreateMenuOption } from './tab-create-menu-options'

type CreateMenu = {
  menuOptions: TabCreateMenuOption[]
  onSelectMenuOption: (option: TabCreateMenuOption) => void
}

/** The + menu's searchable options with enabled plugins' tab panels, and a select handler that
 *  opens those panels itself and hands every other option on. */
export function usePluginPanelMenuOptions(
  menu: CreateMenu,
  worktreeId: string,
  groupId: string
): CreateMenu {
  const panels = usePluginTabPanels()
  // The floating workspace draws its own tab contents and offers no panel tabs.
  const offered = worktreeId !== FLOATING_TERMINAL_WORKTREE_ID
  const { menuOptions, onSelectMenuOption } = menu
  const options = useMemo(
    () =>
      offered && panels.length > 0 ? withPluginPanelMenuOptions(menuOptions, panels) : menuOptions,
    [menuOptions, offered, panels]
  )
  if (options === menuOptions) {
    return menu
  }
  return {
    menuOptions: options,
    onSelectMenuOption: (option) => {
      if (option.kind !== 'open-plugin-panel') {
        onSelectMenuOption(option)
        return
      }
      if (option.pluginPanel) {
        void openPluginPanelTab(option.pluginPanel, { worktreeId, groupId })
      }
    }
  }
}
