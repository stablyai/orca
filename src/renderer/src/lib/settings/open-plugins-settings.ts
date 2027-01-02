import { useAppStore } from '@/store/index'
import type { AppState } from '@/store/types'

type SettingsTarget = Parameters<AppState['openSettingsTarget']>[0]

function navigateToPluginsSettings(intent?: SettingsTarget['intent']): void {
  const state = useAppStore.getState()
  state.openSettingsTarget({ pane: 'plugins', repoId: null, intent })
  state.openSettingsPage()
}

export function openPluginsSettings(): void {
  navigateToPluginsSettings()
}

export function togglePluginsSettings(): void {
  navigateToPluginsSettings('toggle')
}

/** Settings > Plugins only switches panes; the rail's Plugins page opens Settings first. */
export function openShortcutsSettingsFromPlugins(fromRailPage: boolean): void {
  const state = useAppStore.getState()
  state.openSettingsTarget({ pane: 'shortcuts', repoId: null })
  if (fromRailPage) {
    state.openSettingsPage()
  }
}
