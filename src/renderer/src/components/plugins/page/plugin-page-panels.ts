import { useMemo } from 'react'
import { useAppStore } from '@/store/index'
import {
  useLeftNavigationPluginPanels,
  type ActivePluginPanel
} from '@/store/plugins/catalog/plugin-contribution-catalog'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'

/**
 * The page panels that get a navigation entry: `left-navigation` panels of live, approved plugins, in plugin order.
 * None while the plugin system is off, or in a paired web client (plugins run only in the desktop app).
 */
export function usePluginPagePanels(): ActivePluginPanel[] {
  const pluginSystemEnabled = useAppStore((s) => s.settings?.pluginSystemEnabled === true)
  const panels = useLeftNavigationPluginPanels()
  return useMemo(
    () => (pluginSystemEnabled && !isWebClientLocation() ? panels : []),
    [panels, pluginSystemEnabled]
  )
}
