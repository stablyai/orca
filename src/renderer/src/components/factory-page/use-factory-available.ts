import { usePluginPanels } from '@/store/plugins/catalog/plugin-contribution-catalog'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { FACTORY_MAIN_TAB_KEY } from './quibo-factory-view'

/** True when the Factory plugin is installed and enabled, so its entry points can show. */
export function useFactoryAvailable(): boolean {
  const enabled = useAppStoreKey('settings', (settings) => settings?.pluginSystemEnabled === true)
  const panels = usePluginPanels()
  return enabled && panels.some((panel) => panel.tabKey === FACTORY_MAIN_TAB_KEY)
}
