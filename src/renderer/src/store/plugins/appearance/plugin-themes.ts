import {
  isPluginThemeRegistration,
  type PluginThemeRegistration
} from '../../../../../shared/plugins/artifacts/plugin-theme-artifact'
import {
  isPluginTerminalThemeRegistration,
  type PluginTerminalThemeRegistration
} from '../../../../../shared/plugins/artifacts/plugin-terminal-theme-artifact'
import { useEffect } from 'react'
import { createPluginContentListStore } from '../catalog/plugin-content-list-store'
import { refreshedTerminalPluginPalettes } from '../../../../../shared/terminal-themes/terminal-plugin-palettes'
import {
  applyPluginAppTheme,
  readCachedPluginAppTheme
} from '../../../app-shell/appearance/document-theme'
import { syncTitleBarOverlayColors } from '../../../app-shell/chrome/sync-title-bar-overlay-colors'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import { useSettingsDarkTheme } from '@/hooks/theme/use-document-dark-theme'
import { pluginAppThemeSlotUpdate } from '../../../../../shared/plugins/appearance/plugin-theme-settings'
import { isPluginContentSwitchedOff } from '../../../../../shared/plugins/plugin-system-settings'
import { appStoreActions } from '@/store/actions'

const appThemes = createPluginContentListStore<PluginThemeRegistration>({
  kind: 'themes',
  list: (api) => api.listThemes,
  isEntry: isPluginThemeRegistration
})

const terminalThemes = createPluginContentListStore<PluginTerminalThemeRegistration>({
  kind: 'terminal themes',
  list: (api) => api.listTerminalThemes,
  isEntry: isPluginTerminalThemeRegistration
})

export const usePluginThemeStore = appThemes.useStore
export const usePluginThemes = appThemes.useEntries
export const usePluginTerminalThemeStore = terminalThemes.useStore
export const usePluginTerminalThemes = terminalThemes.useEntries

/** Keeps the saved snapshot of selected plugin terminal palettes current as plugins update. */
export function usePluginTerminalPaletteRefresh(): void {
  const pluginTerminalThemes = usePluginTerminalThemes()
  const terminalThemeDark = useAppStoreKey('settings', (settings) => settings?.terminalThemeDark)
  const terminalThemeLight = useAppStoreKey('settings', (settings) => settings?.terminalThemeLight)
  const terminalPluginPalettes = useAppStoreKey(
    'settings',
    (settings) => settings?.terminalPluginPalettes
  )
  const updateSettings = appStoreActions.updateSettings
  useEffect(() => {
    if (terminalThemeDark === undefined || terminalThemeLight === undefined) {
      return
    }
    const update = refreshedTerminalPluginPalettes(
      { terminalThemeDark, terminalThemeLight, terminalPluginPalettes },
      pluginTerminalThemes
    )
    if (update) {
      void updateSettings(update)
    }
  }, [
    terminalThemeDark,
    terminalThemeLight,
    terminalPluginPalettes,
    pluginTerminalThemes,
    updateSettings
  ])
}

/** Moves a legacy single plugin theme into its mode's slot and drops a startup paint the
 *  settings no longer back. */
export function usePluginAppThemeSync(): void {
  const pluginThemes = usePluginThemes()
  const loaded = usePluginThemeStore((s) => s.loaded)
  const updateSettings = appStoreActions.updateSettings
  const dark = useSettingsDarkTheme()
  const legacyPluginAppThemeId = useAppStoreKey('settings', (settings) => settings?.pluginAppTheme)
  // Undefined skips startup validation, null means no cached plugin can apply.
  const startupTheme = useAppStoreFields(['settings'], ({ settings }) => {
    if (loaded || !settings) {
      return undefined
    }
    const selected = dark ? settings.pluginAppThemeDark : settings.pluginAppThemeLight
    return selected && !isPluginContentSwitchedOff(settings, selected) ? selected : null
  })

  useEffect(() => {
    if (startupTheme === undefined) {
      return
    }
    const cached = readCachedPluginAppTheme()
    if (cached && cached.id !== startupTheme) {
      applyPluginAppTheme(null)
      syncTitleBarOverlayColors()
    }
  }, [startupTheme])

  const legacy =
    loaded && legacyPluginAppThemeId
      ? pluginThemes.find((theme) => theme.id === legacyPluginAppThemeId)
      : null
  useEffect(() => {
    // Why wait for the theme: only it knows which slot it belongs in; `theme` already holds its base.
    if (legacy) {
      void updateSettings({
        ...pluginAppThemeSlotUpdate(legacy.base, legacy.id),
        pluginAppTheme: null,
        themeBeforePlugin: null
      })
    }
  }, [legacy, updateSettings])
}
