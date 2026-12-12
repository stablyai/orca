import {
  isPluginThemeRegistration,
  type PluginThemeRegistration
} from '../../../../../shared/plugins/artifacts/plugin-theme-artifact'
import {
  isPluginTerminalThemeRegistration,
  type PluginTerminalThemeRegistration
} from '../../../../../shared/plugins/artifacts/plugin-terminal-theme-artifact'
import { useEffect } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { createPluginContentListStore } from '../catalog/plugin-content-list-store'
import { refreshedTerminalPluginPalettes } from '../../../lib/terminal/themes/terminal-plugin-palettes'
import {
  applyPluginAppTheme,
  readCachedPluginAppTheme
} from '../../../app-shell/appearance/document-theme'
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
  const paletteSettings = useAppStore(
    useShallow((s) =>
      s.settings
        ? {
            terminalThemeDark: s.settings.terminalThemeDark,
            terminalThemeLight: s.settings.terminalThemeLight,
            terminalPluginPalettes: s.settings.terminalPluginPalettes
          }
        : null
    )
  )
  const updateSettings = useAppStore((s) => s.updateSettings)
  useEffect(() => {
    const update =
      paletteSettings && refreshedTerminalPluginPalettes(paletteSettings, pluginTerminalThemes)
    if (update) {
      void updateSettings(update)
    }
  }, [paletteSettings, pluginTerminalThemes, updateSettings])
}

/** Moves a legacy single plugin theme into its mode's slot and drops a startup paint the
 *  settings no longer back. */
export function usePluginAppThemeSync(): void {
  const pluginThemes = usePluginThemes()
  const loaded = usePluginThemeStore((s) => s.loaded)
  const updateSettings = useAppStore((s) => s.updateSettings)
  const dark = useSettingsDarkTheme()
  const { hasSettings, selected, disabled, legacyPluginAppThemeId } = useAppStore(
    useShallow((s) => {
      const active =
        (dark ? s.settings?.pluginAppThemeDark : s.settings?.pluginAppThemeLight) ?? null
      return {
        hasSettings: s.settings !== null,
        selected: active,
        disabled: !active || isPluginContentSwitchedOff(s.settings ?? undefined, active),
        legacyPluginAppThemeId: s.settings?.pluginAppTheme ?? null
      }
    })
  )

  useEffect(() => {
    const cached = readCachedPluginAppTheme()
    // Why before the list loads: the settings already say whether the cached paint still applies.
    if (hasSettings && !loaded && cached && (cached.id !== selected || disabled)) {
      applyPluginAppTheme(null)
    }
  }, [hasSettings, loaded, selected, disabled])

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
