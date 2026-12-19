import { useEffect, useMemo, useRef, type RefObject } from 'react'
import { useShallow } from '@/store/shallow'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import { MATCH_TERMINAL_APP_THEME } from '../../../../shared/plugins/appearance/plugin-theme-settings'
import type { PluginThemeRegistration } from '../../../../shared/plugins/artifacts/plugin-theme-artifact'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import { usePluginThemeStore, usePluginThemes } from '../../store/plugins/appearance/plugin-themes'
import { useDocumentDarkTheme, useSettingsDarkTheme } from '@/hooks/theme/use-document-dark-theme'
import { useContextualAppTheme } from './use-contextual-app-theme'
import { resolveDashboardAppTheme, useDashboardAppThemeSync } from './dashboard-app-theme-sync'
import { useSystemPrefersDark } from '@/hooks/theme/use-system-prefers-dark'
import {
  applyCachedPluginAppTheme,
  applyDocumentTheme,
  applyPluginAppTheme,
  cacheStartupPluginAppTheme,
  readCachedPluginAppTheme,
  resolveDocumentTheme
} from './document-theme'
import { browserColorProbe } from './plugin-theme-tokens'
import { syncTitleBarOverlayColors } from '../chrome/sync-title-bar-overlay-colors'
import {
  resolvePaintedTheme,
  synthesizeTerminalAppTheme,
  type TerminalAppTheme
} from './terminal-app-theme'

/** The Match Terminal app theme while the requested mode's slot selects it, else null. */
function useTerminalAppTheme(selected: boolean, requestedDark: boolean): TerminalAppTheme | null {
  const systemPrefersDark = useSystemPrefersDark()
  // Why the requested mode, not the setting: a capture's --theme picks that mode's palette.
  const theme: GlobalSettings['theme'] = requestedDark ? 'dark' : 'light'
  // Why only these fields: unrelated settings writes must not re-derive and repaint the theme.
  const inputs = useAppStoreFields(
    ['settings'],
    useShallow((s) =>
      selected && s.settings
        ? {
            theme,
            terminalThemeDark: s.settings.terminalThemeDark,
            terminalThemeLight: s.settings.terminalThemeLight,
            terminalUseSeparateLightTheme: s.settings.terminalUseSeparateLightTheme,
            terminalCustomThemes: s.settings.terminalCustomThemes,
            terminalPluginPalettes: s.settings.terminalPluginPalettes,
            pluginSystemEnabled: s.settings.pluginSystemEnabled,
            disabledPlugins: s.settings.disabledPlugins,
            terminalColorOverrides: s.settings.terminalColorOverrides,
            terminalColorOverridesLight: s.settings.terminalColorOverridesLight
          }
        : null
    )
  )
  return useMemo(
    () =>
      inputs ? synthesizeTerminalAppTheme(inputs, systemPrefersDark, browserColorProbe) : null,
    [inputs, systemPrefersDark]
  )
}

export type AppThemePaintState = {
  theme: GlobalSettings['theme'] | undefined
  dark: boolean
  requestedDark: boolean
  appTheme: TerminalAppTheme | PluginThemeRegistration | null
  pluginTheme: PluginThemeRegistration | null
  pluginThemes: PluginThemeRegistration[]
  pluginThemesLoaded: boolean
  ready: boolean
  /** The tokens the app theme painted, after its contrast check. */
  appPainted: RefObject<Readonly<Record<string, string>>>
}

/** Paints the document in the selected app theme (a plugin's or Match Terminal's) and its mode.
 *  Every Orca window runs this, so pop-outs follow the main window's theme. */
export function useAppThemePaint(isDashboard = false): AppThemePaintState {
  const theme = useAppStoreKey('settings', (settings) => settings?.theme)
  const requestedDark = useSettingsDarkTheme()
  const dark = useDocumentDarkTheme()
  const selected = useAppStoreKey('settings', (settings) =>
    requestedDark ? settings?.pluginAppThemeDark : settings?.pluginAppThemeLight
  )
  const pluginThemes = usePluginThemes()
  const matchTerminal = selected === MATCH_TERMINAL_APP_THEME
  const terminalTheme = useTerminalAppTheme(matchTerminal, requestedDark)
  // Why find by id: a disabled or removed plugin drops out of the list, which restores built-in colors.
  const anchor =
    pluginThemes.find((entry) => entry.id === selected && (entry.base === 'dark') === dark) ?? null
  const resolved = useContextualAppTheme(isDashboard ? null : anchor, pluginThemes)
  const dashboardSelection = useDashboardAppThemeSync(
    isDashboard,
    anchor?.contextRules ? anchor.id : null,
    anchor?.contextRules ? (resolved?.id ?? null) : null
  )
  const pluginTheme = isDashboard
    ? resolveDashboardAppTheme(anchor, pluginThemes, dashboardSelection)
    : resolved
  // Why match the mode, like plugin themes: a capture's --theme paints that mode even where
  // Match Terminal follows a terminal of the other.
  const terminalPaints = terminalTheme !== null && (terminalTheme.base === 'dark') === dark
  const paintedTerminalTheme = terminalPaints ? terminalTheme : null
  const appTheme = matchTerminal ? paintedTerminalTheme : pluginTheme
  const startupTheme = matchTerminal ? paintedTerminalTheme : anchor
  // Why Match Terminal needn't wait: it derives from settings alone, not the plugin list.
  const pluginThemesLoaded = usePluginThemeStore((s) => s.loaded)
  const ready = matchTerminal || pluginThemesLoaded
  const appPainted = useRef<Readonly<Record<string, string>>>({})

  useEffect(() => {
    if (theme) {
      // Why the painted mode: Match Terminal may show a terminal theme of the other mode.
      applyDocumentTheme(dark ? 'dark' : 'light')
      syncTitleBarOverlayColors()
    }
  }, [theme, dark])

  useEffect(() => {
    // Why wait for the list: until it loads, the startup cache is still the right paint.
    // Why theme too: contrast is checked against the built-ins of the current mode.
    if (ready && theme) {
      appPainted.current = applyPluginAppTheme(appTheme, { storage: null })
      syncTitleBarOverlayColors()
    }
  }, [appTheme, ready, theme, dark])

  useEffect(() => {
    if (ready && theme) {
      cacheStartupPluginAppTheme(startupTheme)
    }
  }, [ready, startupTheme, theme])

  return {
    theme,
    dark,
    requestedDark,
    appTheme,
    pluginTheme,
    pluginThemes,
    pluginThemesLoaded,
    ready,
    appPainted
  }
}

/** First paint of a pop-out window: its mode, and its last app theme while settings still pick it.
 *  The cache lives in the window's own in-memory partition, so a first open shows built-ins until
 *  the theme list loads. */
export function applyStartupAppTheme(settings: GlobalSettings | null): void {
  const painted = resolvePaintedTheme(settings)
  applyDocumentTheme(painted, { disableTransitions: false })
  const cached = readCachedPluginAppTheme()
  const requestedDark = resolveDocumentTheme(settings?.theme ?? 'system')
  const selected = requestedDark ? settings?.pluginAppThemeDark : settings?.pluginAppThemeLight
  if (
    cached &&
    cached.id === selected &&
    (cached.base === 'dark') === resolveDocumentTheme(painted)
  ) {
    applyCachedPluginAppTheme(cached)
  }
}
