import { useMemo } from 'react'
import {
  pluginPanelAccessibleTitle,
  resolvePluginPanelIcon
} from '@/components/right-sidebar/plugin-panels/plugin-panel-activity-items'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store/index'
import {
  collectActivePluginPanels,
  usePluginPanels,
  usePluginPanelsStore,
  type ActivePluginPanel
} from '@/store/plugins/catalog/plugin-contribution-catalog'
import { usePluginPageRoute } from '@/store/plugins/navigation/plugin-page-route'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { isOrcaRailName } from './orca-rail-names'

type PluginRailPage = {
  tabKey: ActivePluginPanel['tabKey']
  label: string
  Icon: ReturnType<typeof resolvePluginPanelIcon>
  current: boolean
}

const pagesKey = (panels: readonly ActivePluginPanel[]): string =>
  panels
    .filter((panel) => panel.page)
    .map((panel) => panel.tabKey)
    .join()

/** Changes with the set of pages; read outside React, before a change is drawn. */
export function readPluginRailPagesKey(): string {
  return useAppStore.getState().settings?.pluginSystemEnabled === true
    ? pagesKey(collectActivePluginPanels(usePluginPanelsStore.getState().plugins))
    : ''
}

/** The enabled plugins' pages as the rail names them, in install order. */
export function usePluginRailPages(): {
  pages: readonly PluginRailPage[]
  key: string
  /** The Plugins view shows a plugin's page, not its catalog. */
  pageShown: boolean
} {
  const t = useTranslate()
  const pluginSystemEnabled = useAppStoreKey(
    'settings',
    (settings) => settings?.pluginSystemEnabled === true
  )
  const panels = usePluginPanels()
  const route = usePluginPageRoute((state) => state.tabKey)
  const shown = useAppStoreKey('activeView', (view) => view === 'plugins') ? route : null
  return useMemo(() => {
    const pages = (pluginSystemEnabled ? panels : [])
      .filter((panel) => panel.page)
      .map((panel) => {
        const name = panel.pluginName.trim() || panel.pluginKey
        const label = pluginPanelAccessibleTitle(name, panel.title)
        return {
          tabKey: panel.tabKey,
          // As in the sidebar, a plugin's entry never reads as one of Orca's own.
          label: isOrcaRailName(label, t) ? `${label} (${panel.pluginKey})` : label,
          Icon: resolvePluginPanelIcon(panel.icon, panel.iconPath),
          current: panel.tabKey === shown
        }
      })
    return { pages, key: pluginSystemEnabled ? pagesKey(panels) : '', pageShown: shown !== null }
  }, [panels, pluginSystemEnabled, shown, t])
}
