import { openPluginPanelTab } from '@/lib/plugins/panels/show-plugin-panel'
import { usePluginTabPanels } from '@/store/plugins/panel-tabs/plugin-tab-panels'
import { PluginPanelGlyph } from '../plugin-panel-tabs/PluginPanelGlyph'
import { pluginPanelCreateRowId } from './plugin-panel-menu-options'
import type { TabBarCreateRowItem } from './tab-bar-create-row-item'

/** One create row icon per enabled plugin panel that opens as a tab. Pressing it opens the panel
 *  in this group of the active workspace, or brings forward the tab the workspace already has for it. */
export function usePluginPanelCreateRowItems(
  groupId: string,
  offered: boolean
): TabBarCreateRowItem[] {
  const panels = usePluginTabPanels()
  if (!offered) {
    return []
  }
  return panels.map((panel) => ({
    id: pluginPanelCreateRowId(panel),
    label: panel.title,
    detail: panel.pluginName,
    icon: <PluginPanelGlyph panel={panel} className="size-4" />,
    run: () => {
      void openPluginPanelTab(panel, { groupId })
    }
  }))
}
