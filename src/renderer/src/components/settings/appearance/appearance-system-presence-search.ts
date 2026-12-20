import { translate } from '@/i18n/i18n'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import { getRendererAppPlatform } from '@/app-shell/platform/renderer-app-platform'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import type { SettingsSearchEntry } from '../search/settings-search'
import { translateSearchKeyword } from '../search/settings-search-keywords'

const getSystemTrayEntryCatalog = createLocalizedCatalog((): SettingsSearchEntry[] => [
  {
    title: translate(
      'auto.components.settings.appearance.search.d408ece868',
      'Minimize to tray on close'
    ),
    description: translate(
      'auto.components.settings.appearance.search.4d5b9427b5',
      'Close the window to keep Orca running in the tray. On Linux without a detected tray, Orca minimizes.'
    ),
    keywords: [
      ...translateSearchKeyword('auto.components.settings.appearance.search.tray.tray', 'tray'),
      ...translateSearchKeyword(
        'auto.components.settings.appearance.search.tray.system',
        'system tray'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.appearance.search.tray.minimize',
        'minimize'
      ),
      ...translateSearchKeyword('auto.components.settings.appearance.search.tray.close', 'close'),
      ...translateSearchKeyword('auto.components.settings.appearance.search.e5bc35d59e', 'window'),
      ...translateSearchKeyword(
        'auto.components.settings.appearance.search.tray.notification',
        'notification area'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.appearance.search.tray.background',
        'background'
      )
    ]
  }
])

// Linux has a tray too, but only the Windows tray opens the agents panel.
const getTrayAgentPanelEntryCatalog = createLocalizedCatalog((): SettingsSearchEntry[] => [
  {
    title: translate('settings.appearance.trayAgentPanel.title', 'Show agents from tray icon'),
    description: translate(
      'settings.appearance.trayAgentPanel.description',
      'Click the tray icon to see running agents by project and worktree. Double-click to open Orca. Right-click for the menu.'
    ),
    keywords: [
      ...translateSearchKeyword('auto.components.settings.appearance.search.tray.tray', 'tray'),
      ...translateSearchKeyword(
        'auto.components.settings.appearance.search.tray.system',
        'system tray'
      ),
      ...translateSearchKeyword('settings.appearance.menuBarAgentPanel.keyword.agents', 'agents'),
      ...translateSearchKeyword('settings.appearance.menuBarAgentPanel.keyword.panel', 'panel'),
      ...translateSearchKeyword('settings.appearance.menuBarAgentPanel.keyword.running', 'running')
    ]
  }
])

const getMenuBarIconEntryCatalog = createLocalizedCatalog((): SettingsSearchEntry[] => [
  {
    title: translate('settings.appearance.menuBarIcon.026624e2ec', 'Show menu bar icon'),
    description: translate(
      'settings.appearance.menuBarIcon.description',
      'Access Orca and check activity from the macOS menu bar.'
    ),
    keywords: [
      ...translateSearchKeyword('settings.appearance.menuBarIcon.keyword.menuBar', 'menu bar', {
        englishOnly: true
      }),
      ...translateSearchKeyword('auto.components.settings.appearance.search.tray.tray', 'tray'),
      ...translateSearchKeyword('auto.components.settings.appearance.search.1f2880a9d5', 'orca'),
      ...translateSearchKeyword(
        'settings.appearance.menuBarIcon.keyword.statusItem',
        'status item',
        { englishOnly: true }
      ),
      ...translateSearchKeyword('settings.appearance.menuBarIcon.keyword.activity', 'activity', {
        englishOnly: true
      }),
      ...translateSearchKeyword(
        'auto.components.settings.appearance.search.tray.background',
        'background'
      )
    ]
  },
  {
    title: translate(
      'settings.appearance.menuBarAgentPanel.title',
      'Show agents from menu bar icon'
    ),
    description: translate(
      'settings.appearance.menuBarAgentPanel.description',
      'Click the menu bar icon to see running agents by project and worktree. Right-click for the menu.'
    ),
    keywords: [
      ...translateSearchKeyword('settings.appearance.menuBarIcon.keyword.menuBar', 'menu bar', {
        englishOnly: true
      }),
      ...translateSearchKeyword('settings.appearance.menuBarAgentPanel.keyword.agents', 'agents'),
      ...translateSearchKeyword('settings.appearance.menuBarAgentPanel.keyword.panel', 'panel'),
      ...translateSearchKeyword('settings.appearance.menuBarAgentPanel.keyword.running', 'running')
    ]
  }
])

type SystemPresenceSearchOptions = {
  showMenuBarIcon?: boolean
  showSystemTray?: boolean
  showTrayAgentPanel?: boolean
}

export function getSystemTrayEntries(
  options: SystemPresenceSearchOptions = {}
): SettingsSearchEntry[] {
  const show =
    options.showSystemTray ??
    // Web clients have no local tray.
    (['win32', 'linux'].includes(getRendererAppPlatform()) && !isWebClientLocation())
  return show ? getSystemTrayEntryCatalog() : []
}

export function getTrayAgentPanelEntries(
  options: SystemPresenceSearchOptions = {}
): SettingsSearchEntry[] {
  const show =
    options.showTrayAgentPanel ?? (getRendererAppPlatform() === 'win32' && !isWebClientLocation())
  return show ? getTrayAgentPanelEntryCatalog() : []
}

export function getMenuBarIconEntries(
  options: SystemPresenceSearchOptions = {}
): SettingsSearchEntry[] {
  const show =
    options.showMenuBarIcon ?? (getRendererAppPlatform() === 'darwin' && !isWebClientLocation())
  return show ? getMenuBarIconEntryCatalog() : []
}
