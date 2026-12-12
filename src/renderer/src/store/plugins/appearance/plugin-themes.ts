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
import { refreshedTerminalPluginPalettes } from '../../../lib/terminal/themes/terminal-plugin-palettes'
import {
  applyPluginAppTheme,
  readCachedPluginAppTheme
} from '../../../app-shell/appearance/document-theme'
import { syncTitleBarOverlayColors } from '../../../app-shell/chrome/sync-title-bar-overlay-colors'
import { useAppStore } from '../../index'
import { useSettingsDarkTheme } from '@/hooks/theme/use-document-dark-theme'
import { pluginAppThemeSlotUpdate } from '../../../../../shared/plugins/appearance/plugin-theme-settings'
import { isPluginContentSwitchedOff } from '../../../../../shared/plugins/plugin-system-settings'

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
  const settings = useAppStore((s) => s.settings)
  const updateSettings = useAppStore((s) => s.updateSettings)
  useEffect(() => {
    const update = settings && refreshedTerminalPluginPalettes(settings, pluginTerminalThemes)
    if (update) {
      void updateSettings(update)
    }
  }, [settings, pluginTerminalThemes, updateSettings])
}

/** Moves a legacy single plugin theme into its mode's slot and drops a startup paint the
 *  settings no longer back. */
export function usePluginAppThemeSync(): void {
  const pluginThemes = usePluginThemes()
  const loaded = usePluginThemeStore((s) => s.loaded)
  const settings = useAppStore((s) => s.settings)
  const updateSettings = useAppStore((s) => s.updateSettings)
  const dark = useSettingsDarkTheme()
  const selected = (dark ? settings?.pluginAppThemeDark : settings?.pluginAppThemeLight) ?? null
  const disabled = !selected || isPluginContentSwitchedOff(settings ?? undefined, selected)

  useEffect(() => {
    const cached = readCachedPluginAppTheme()
    // Why before the list loads: the settings already say whether the cached paint still applies.
    if (settings && !loaded && cached && (cached.id !== selected || disabled)) {
      applyPluginAppTheme(null)
      syncTitleBarOverlayColors()
    }
  }, [settings, loaded, selected, disabled])

  const legacy = loaded ? pluginThemes.find((theme) => theme.id === settings?.pluginAppTheme) : null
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
