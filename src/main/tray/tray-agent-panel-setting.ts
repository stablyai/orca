import type { GlobalSettings } from '../../shared/settings/global-settings-types'

/** macOS shows the panel unless turned off; Windows only once turned on, since a click there opens Orca. */
export function trayAgentPanelSettingOn(
  platform: NodeJS.Platform,
  settings: Pick<GlobalSettings, 'showMenuBarAgentPanel' | 'showTrayAgentPanel'>
): boolean {
  if (platform === 'darwin') {
    return settings.showMenuBarAgentPanel !== false
  }
  return platform === 'win32' && settings.showTrayAgentPanel === true
}
