import type { ActivePluginPanel } from '@/store/plugins/catalog/plugin-contribution-catalog'
import type { TabCreateMenuOption } from './tab-create-menu-options'

/** A plugin panel that opens as a tab, as the + menu offers it. */
export type TabCreateMenuPluginPanel = Pick<
  ActivePluginPanel,
  'id' | 'pluginKey' | 'pluginName' | 'tabKey' | 'title' | 'icon' | 'iconPath'
>

/** The id the create row's saved arrangement keeps for a panel; renaming it loses its placement. */
export function pluginPanelCreateRowId(panel: Pick<ActivePluginPanel, 'pluginKey' | 'id'>): string {
  return `plugin-panel:${panel.pluginKey}/${panel.id}`
}

/** Adds enabled plugins' tab panels after the built-in options, and only where New Markdown is
 *  offered: a panel tab needs the same full tab strip a file tab does. */
export function withPluginPanelMenuOptions(
  options: readonly TabCreateMenuOption[],
  panels: readonly TabCreateMenuPluginPanel[]
): TabCreateMenuOption[] {
  if (panels.length === 0 || !options.some((option) => option.kind === 'new-markdown')) {
    return [...options]
  }
  return [
    ...options,
    ...panels.map((panel): TabCreateMenuOption => ({
      id: `open-${pluginPanelCreateRowId(panel)}`,
      kind: 'open-plugin-panel',
      label: panel.title,
      pluginPanel: panel,
      keywords: [panel.pluginName]
    }))
  ]
}
