import type { PluginHostListEntry } from '../../../../../shared/plugins/plugin-list-entry'
import {
  collectActivePluginPanels,
  collectInstalledPluginTabKeys,
  usePluginListDerived,
  type ActivePluginPanel
} from '../catalog/plugin-contribution-catalog'

/** True for a panel its manifest places in a tab of the central area; the sidebar otherwise. */
export function isPluginTabPanel(panel: { placement?: string }): boolean {
  return panel.placement === 'tab'
}

/** Enabled plugins' panels that open as tabs. */
export function collectPluginTabPanels(
  plugins: readonly PluginHostListEntry[]
): ActivePluginPanel[] {
  return collectActivePluginPanels(plugins).filter(isPluginTabPanel)
}

/** Enabled plugins' panels that live in the right sidebar. */
export function collectPluginSidebarPanels(
  plugins: readonly PluginHostListEntry[]
): ActivePluginPanel[] {
  return collectActivePluginPanels(plugins).filter((panel) => !isPluginTabPanel(panel))
}

/** Installed keys a saved sidebar route may name: a tab panel is never a sidebar route. */
export function collectInstalledSidebarPluginTabKeys(
  plugins: readonly PluginHostListEntry[]
): Set<string> {
  const keys = collectInstalledPluginTabKeys(plugins)
  for (const plugin of plugins) {
    for (const panel of plugin.panels) {
      if (isPluginTabPanel(panel)) {
        keys.delete(panel.tabKey)
      }
    }
  }
  return keys
}

export function usePluginTabPanels(): ActivePluginPanel[] {
  return usePluginListDerived(collectPluginTabPanels)
}

export function usePluginSidebarPanels(): ActivePluginPanel[] {
  return usePluginListDerived(collectPluginSidebarPanels)
}
