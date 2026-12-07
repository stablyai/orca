import {
  hostAcceptsSettingWrite,
  readHostOwnedSetting,
  type HostOwnedSettings
} from '../../../src/shared/settings/host-owned-settings'
import { TERMINAL_THEME_CATALOG } from '../../../src/shared/terminal-themes/terminal-theme-catalog'
import { settingsField } from './mobile-settings-projection'

export type HostTerminalThemeKey =
  | 'terminalThemeDark'
  | 'terminalThemeLight'
  | 'terminalUseSeparateLightTheme'

export type HostTerminalThemeSettings = Partial<Pick<HostOwnedSettings, HostTerminalThemeKey>>

const HOST_TERMINAL_THEME_KEYS: readonly HostTerminalThemeKey[] = [
  'terminalThemeDark',
  'terminalThemeLight',
  'terminalUseSeparateLightTheme'
]

/** The terminal theme settings this host both reports and accepts; an older host leaves the rest out, so their rows hide. */
export function hostTerminalThemeSettings(settings: unknown): HostTerminalThemeSettings {
  if (settings === null || typeof settings !== 'object') {
    return {}
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a non-null object; every field is parsed by its schema below.
  const record = settings as Readonly<Record<string, unknown>>
  const result: Record<string, unknown> = {}
  for (const key of HOST_TERMINAL_THEME_KEYS) {
    const value = hostAcceptsSettingWrite(record, key)
      ? readHostOwnedSetting(record, key)
      : undefined
    if (value !== undefined) {
      result[key] = value
    }
  }
  return result
}

/** The settings member of a settings.get / settings.update reply, or undefined. */
export function hostTerminalThemeSettingsFromReply(reply: unknown): HostTerminalThemeSettings {
  return hostTerminalThemeSettings(settingsField(reply, 'settings'))
}

export type TerminalThemeChoice = { name: string; background?: string; foreground?: string }

const BUILT_IN_THEME_CHOICES: readonly TerminalThemeChoice[] = Object.keys(TERMINAL_THEME_CATALOG)
  .sort((a, b) => a.localeCompare(b))
  .map((name) => ({
    name,
    background: TERMINAL_THEME_CATALOG[name]?.background,
    foreground: TERMINAL_THEME_CATALOG[name]?.foreground
  }))

/** Built-in themes, plus the host's current one when it is a custom, plugin or newer-host theme. */
export function terminalThemeChoices(current: string | undefined): readonly TerminalThemeChoice[] {
  if (!current || Object.hasOwn(TERMINAL_THEME_CATALOG, current)) {
    return BUILT_IN_THEME_CHOICES
  }
  return [{ name: current }, ...BUILT_IN_THEME_CHOICES]
}
