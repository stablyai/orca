import type {
  PluginHostListEntry,
  PluginHostPanel
} from '../../../../../shared/plugins/plugin-list-entry'
import { usePluginPanelsStore } from '@/store/plugins/catalog/plugin-contribution-catalog'
import { isPluginTabPanel } from '@/store/plugins/panel-tabs/plugin-tab-panels'

/** `orca plugin shot` measures and resizes the right sidebar, which a tab panel is never in. */
export const PLUGIN_VIEW_TAB_PANEL_SHOT_MESSAGE =
  'This panel opens in a tab (its manifest sets placement "tab"), which `orca plugin shot` does not capture yet. `orca plugin open` shows it.'

export const PLUGIN_VIEW_TAB_PANEL_NOT_OPENED_MESSAGE =
  'Orca could not open this panel in a tab of the active workspace. Try again.'

/** The installed panel behind a tab key when its manifest places it in a tab; null otherwise. */
export function findPluginViewTabPanel(
  tabKey: string,
  plugins: readonly PluginHostListEntry[] = usePluginPanelsStore.getState().plugins
): PluginHostPanel | null {
  for (const plugin of plugins) {
    const panel = plugin.panels.find((candidate) => candidate.tabKey === tabKey)
    if (panel) {
      return isPluginTabPanel(panel) ? panel : null
    }
  }
  return null
}
