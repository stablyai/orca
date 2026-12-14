import type { PluginThemeRegistration } from '../../../shared/plugins/artifacts/plugin-theme-artifact'
import type { PluginTerminalThemeRegistration } from '../../../shared/plugins/artifacts/plugin-terminal-theme-artifact'
import { pluginAppThemeSlotUpdate } from '../../../shared/plugins/appearance/plugin-theme-settings'
import type { PluginHostParams } from '../../../shared/plugins/workers/plugin-host-api'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import { TERMINAL_COLOR_OVERRIDES_SETTING } from '../../../shared/terminal-themes/terminal-color-overrides'
import { withTerminalPluginPalettes } from '../../../shared/terminal-themes/terminal-plugin-palettes'
import { PluginHostCallError } from '../workers/host-api/plugin-host-call-scope'

/** `list` includes runtime overlays; a static entry absent from it is shadowed. */
type ThemeRegistry<T> = { staticList(): readonly T[]; list(): readonly T[] }

export type PluginInstalledThemes = {
  app: ThemeRegistry<PluginThemeRegistration>
  terminal: ThemeRegistry<PluginTerminalThemeRegistration>
  approved: (pluginKey: string) => boolean
}

function find<T extends { id: string; pluginKey: string }>(
  registry: ThemeRegistry<T>,
  id: string,
  approved: (pluginKey: string) => boolean
): T {
  const entry = registry.staticList().find((candidate) => candidate.id === id)
  if (!entry || !registry.list().includes(entry) || !approved(entry.pluginKey)) {
    throw new PluginHostCallError('invalid_params', 'installed theme not found')
  }
  return entry
}

/** Settings for selecting installed static themes; runtime overlays are intentionally absent. */
export function preparePluginThemeSelection(
  input: PluginHostParams<'appearance.selectTheme'>,
  themes: PluginInstalledThemes,
  settings: GlobalSettings
): { mode: 'dark' | 'light'; settings: Partial<GlobalSettings> } {
  const app = find(themes.app, input.appThemeId, themes.approved)
  const update: Partial<GlobalSettings> = {
    theme: app.base,
    ...pluginAppThemeSlotUpdate(app.base, app.id)
  }
  if (input.terminalThemeId) {
    const terminal = find(themes.terminal, input.terminalThemeId, themes.approved)
    if (terminal.mode !== app.base && terminal.mode !== 'unknown') {
      throw new PluginHostCallError(
        'invalid_params',
        'terminal theme mode does not match app theme'
      )
    }
    Object.assign(
      update,
      app.base === 'dark'
        ? { terminalThemeDark: terminal.id }
        : { terminalThemeLight: terminal.id, terminalUseSeparateLightTheme: true },
      { [TERMINAL_COLOR_OVERRIDES_SETTING[app.base]]: undefined }
    )
  }
  return {
    mode: app.base,
    settings: input.terminalThemeId
      ? withTerminalPluginPalettes(settings, update, themes.terminal.staticList())
      : update
  }
}
