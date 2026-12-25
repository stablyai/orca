import { useAppStore } from '@/store/index'
import { openPluginsSettings } from '@/components/settings/navigation/open-plugins-settings'
import { selectAppRailVisible } from './app-rail-layout'
import { activateRailDestination, isRailDestinationShown } from './app-rail-destinations'

/** The Plugins shortcut: the rail's Plugins page when it is shown, else Settings > Plugins. */
export function openPluginsFromShortcut(): void {
  const state = useAppStore.getState()
  if (selectAppRailVisible(state) && isRailDestinationShown(state, 'plugins')) {
    activateRailDestination('plugins')
    return
  }
  openPluginsSettings()
}
