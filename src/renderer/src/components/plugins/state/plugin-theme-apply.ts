// @protected-copy scope=file
// Why: its Now using / Switch back keys are reused by the language-pack Try it toast.
import { translate } from '@/i18n/i18n'
import { resolveDocumentTheme } from '@/app-shell/appearance/document-theme'
import {
  MATCH_TERMINAL_APP_THEME,
  pluginAppThemeSlotUpdate
} from '../../../../../shared/plugins/appearance/plugin-theme-settings'
import {
  hasTerminalColorOverrides,
  TERMINAL_COLOR_OVERRIDES_SETTING
} from '../../../../../shared/terminal-themes/terminal-color-overrides'
import {
  DEFAULT_TERMINAL_THEME_DARK,
  DEFAULT_TERMINAL_THEME_LIGHT
} from '../../../../../shared/terminal-themes/terminal-theme-defaults'
import { withTerminalPluginPalettes } from '@/lib/terminal/themes/terminal-plugin-palettes'
import { BUILTIN_TERMINAL_THEME_NAMES } from '@/lib/terminal/appearance/terminal-theme'
import { disambiguatedPluginContentLabels } from '@/lib/plugins/plugin-name-disambiguation'
import type { PluginContentLabelItem } from '@/lib/plugins/plugin-name-disambiguation'
import { useAppStore } from '@/store/index'
import { showThemeAppliedToast } from './plugin-action-toast'
import { showWallpaperHint, takeWallpaperHint } from './plugin-wallpaper-hint'
import { usePluginIconThemeStore } from '@/store/plugins/appearance/plugin-icon-themes'
import {
  usePluginThemeStore,
  usePluginTerminalThemeStore
} from '@/store/plugins/appearance/plugin-themes'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import type { PluginThemeRegistration } from '../../../../../shared/plugins/artifacts/plugin-theme-artifact'
import type { PluginTerminalThemeRegistration } from '../../../../../shared/plugins/artifacts/plugin-terminal-theme-artifact'

export function isPluginAppThemeSelected(
  settings: Pick<GlobalSettings, 'pluginAppThemeDark' | 'pluginAppThemeLight'>,
  theme: Pick<PluginThemeRegistration, 'id' | 'base'>
): boolean {
  return (
    (theme.base === 'dark' ? settings.pluginAppThemeDark : settings.pluginAppThemeLight) ===
    theme.id
  )
}

export function pluginTerminalFor(
  theme: PluginThemeRegistration,
  terminals: readonly PluginTerminalThemeRegistration[]
): PluginTerminalThemeRegistration | null {
  const own = terminals.filter(
    (terminal) =>
      terminal.pluginKey === theme.pluginKey &&
      (terminal.mode === theme.base || terminal.mode === 'unknown')
  )
  return (
    own.find((terminal) => terminal.label === theme.label) ?? (own.length === 1 ? own[0] : null)
  )
}

function terminalSlot(
  mode: PluginTerminalThemeRegistration['mode'],
  dark: boolean
): 'terminalThemeDark' | 'terminalThemeLight' {
  return mode === 'light' || (mode === 'unknown' && !dark)
    ? 'terminalThemeLight'
    : 'terminalThemeDark'
}

export function isPluginTerminalThemeSelected(
  settings: GlobalSettings,
  theme: PluginTerminalThemeRegistration,
  dark: boolean
): boolean {
  // Why the showing slot too: a lone theme for the other mode is applied where it can be seen.
  return [terminalSlot(theme.mode, dark), terminalSlot('unknown', dark)].some(
    (slot) =>
      settings[slot] === theme.id &&
      (slot === 'terminalThemeDark' || settings.terminalUseSeparateLightTheme)
  )
}

export function terminalThemeSlotUpdate(
  theme: Pick<PluginTerminalThemeRegistration, 'id' | 'mode'>,
  dark: boolean
): Partial<
  Pick<GlobalSettings, 'terminalThemeDark' | 'terminalThemeLight' | 'terminalUseSeparateLightTheme'>
> {
  const slot = terminalSlot(theme.mode, dark)
  return {
    [slot]: theme.id,
    ...(slot === 'terminalThemeLight' ? { terminalUseSeparateLightTheme: true } : {})
  }
}

export function terminalThemeUpdate(
  settings: GlobalSettings,
  theme: PluginTerminalThemeRegistration,
  dark: boolean,
  terminalThemes: readonly PluginTerminalThemeRegistration[]
): Partial<GlobalSettings> {
  const slot = terminalSlot(theme.mode, dark) === 'terminalThemeLight' ? 'light' : 'dark'
  return withTerminalPluginPalettes(
    settings,
    {
      ...terminalThemeSlotUpdate(theme, dark),
      // A selected theme must replace its slot's overrides or they mask its palette.
      ...(hasTerminalColorOverrides(settings, slot)
        ? { [TERMINAL_COLOR_OVERRIDES_SETTING[slot]]: undefined }
        : {})
    },
    terminalThemes
  )
}

/** The name the theme's picker shows it by, so the toast names the same one. */
function shownLabel(
  theme: { id: string; label: string },
  pickerThemes: readonly PluginContentLabelItem[],
  builtInLabels: readonly string[] = []
): string {
  return disambiguatedPluginContentLabels(pickerThemes, builtInLabels).get(theme.id) ?? theme.label
}

/** Puts one just-installed app theme in its mode's slot, as picking it there would. */
export async function applyPluginAppThemeToSlot(
  pluginKey: string,
  pick: Pick<PluginThemeRegistration, 'base' | 'label'>
): Promise<boolean> {
  const own = (await usePluginThemeStore.getState().fetchEntries()).filter(
    (candidate) => candidate.pluginKey === pluginKey && candidate.base === pick.base
  )
  // Why the lone fallback: a catalog preview's label is display text and may differ from the title.
  const theme =
    own.find((candidate) => candidate.label === pick.label) ?? (own.length === 1 ? own[0] : null)
  if (!theme) {
    return false
  }
  await useAppStore.getState().updateSettings(pluginAppThemeSlotUpdate(pick.base, theme.id))
  showWallpaperHint(theme)
  return true
}

/** The terminal themes applying a pack selects. */
function packTerminalPicks(
  ownTerminals: readonly PluginTerminalThemeRegistration[],
  dark: boolean
): PluginTerminalThemeRegistration[] {
  const terminalFor = (mode: 'light' | 'dark'): PluginTerminalThemeRegistration | undefined =>
    ownTerminals.find((theme) => theme.mode === mode)
  const terminalPicks = [terminalFor('light'), terminalFor('dark')].filter(
    (theme) => theme !== undefined
  )
  if (terminalPicks.length === 0 && ownTerminals[0]) {
    terminalPicks.push(ownTerminals[0])
  }
  const shownMode = dark ? 'dark' : 'light'
  if (terminalPicks.length === 1 && terminalPicks[0].mode !== shownMode) {
    // Why: a lone terminal theme for the other mode would fill a slot nobody sees right now.
    terminalPicks[0] = { ...terminalPicks[0], mode: 'unknown' }
  }
  return terminalPicks
}

/** Defaults for the slots still on a terminal theme that came with a pack `next` replaces. */
function replacedPackTerminalReset(
  settings: GlobalSettings,
  next: Partial<GlobalSettings>,
  apps: readonly PluginThemeRegistration[],
  terminals: readonly PluginTerminalThemeRegistration[]
): Partial<GlobalSettings> {
  const after = { ...settings, ...next }
  const reset: Partial<GlobalSettings> = {}
  for (const slot of ['dark', 'light'] as const) {
    const dark = slot === 'dark'
    const key = dark ? 'terminalThemeDark' : 'terminalThemeLight'
    const current = settings[key]
    const owner = terminals.find((theme) => theme.id === current)?.pluginKey
    // Why: without a separate light theme the dark slot shows in both modes and the light one in none.
    const shownIn = settings.terminalUseSeparateLightTheme
      ? [slot]
      : dark
        ? (['dark', 'light'] as const)
        : []
    const appSelections = (from: GlobalSettings) =>
      shownIn.map((mode) => (mode === 'dark' ? from.pluginAppThemeDark : from.pluginAppThemeLight))
    const ownerApps = (from: GlobalSettings) =>
      apps.filter((app) => app.pluginKey === owner && appSelections(from).includes(app.id))
    const replaced = ownerApps(settings)
    if (
      replaced.length === 0 ||
      ownerApps(after).length > 0 ||
      appSelections(after).includes(MATCH_TERMINAL_APP_THEME) ||
      hasTerminalColorOverrides(settings, slot)
    ) {
      continue
    }
    const ownerTerminals = terminals.filter((theme) => theme.pluginKey === owner)
    // Why: another variant of the pack is the user's own pick and stays.
    const automatic = [
      ...packTerminalPicks(ownerTerminals, dark).map(
        (theme) => terminalThemeSlotUpdate(theme, dark)[key]
      ),
      ...replaced.map((app) => pluginTerminalFor(app, terminals)?.id)
    ]
    if (automatic.includes(current)) {
      reset[key] = dark ? DEFAULT_TERMINAL_THEME_DARK : DEFAULT_TERMINAL_THEME_LIGHT
    }
  }
  return Object.keys(reset).length > 0 ? withTerminalPluginPalettes(after, reset, terminals) : {}
}

/**
 * Applies a plugin's themes right after the user installs or enables it, so the change is
 * visible at once, and offers one click back. Only for clicks; never updates or startup.
 * A light and a dark theme fill both slots; a single theme fills its own mode's slot and
 * switches the app to that mode, since most themes ship one mode and must still show.
 */
export async function applyPluginThemesNow(pluginKey: string): Promise<boolean> {
  const [apps, icons, terminals] = await Promise.all([
    usePluginThemeStore.getState().fetchEntries(),
    usePluginIconThemeStore.getState().fetchEntries(),
    usePluginTerminalThemeStore.getState().fetchEntries()
  ])
  const { settings, updateSettings } = useAppStore.getState()
  const own = <T extends { pluginKey: string }>(list: readonly T[]): T[] =>
    list.filter((entry) => entry.pluginKey === pluginKey)
  const ownApps = own(apps)
  const icon = own(icons)[0]
  const ownTerminals = own(terminals)
  if (!settings || (ownApps.length === 0 && !icon && ownTerminals.length === 0)) {
    return false
  }
  const currentlyDark = resolveDocumentTheme(settings.theme)
  const appFor = (base: 'light' | 'dark'): PluginThemeRegistration | undefined =>
    ownApps.find((theme) => theme.base === base)
  const appSlots = [appFor('light'), appFor('dark')].filter((theme) => theme !== undefined)
  // Why: with one app theme, the app shows that theme's mode once applied.
  const dark = appSlots.length === 1 ? appSlots[0].base === 'dark' : currentlyDark
  const terminalPicks = packTerminalPicks(ownTerminals, dark)
  // Why null, not undefined: an absent key would not overwrite what this apply set.
  const previous: Partial<GlobalSettings> = {
    theme: settings.theme,
    pluginAppThemeLight: settings.pluginAppThemeLight ?? null,
    pluginAppThemeDark: settings.pluginAppThemeDark ?? null,
    pluginIconTheme: settings.pluginIconTheme ?? null,
    terminalThemeDark: settings.terminalThemeDark,
    terminalThemeLight: settings.terminalThemeLight,
    terminalUseSeparateLightTheme: settings.terminalUseSeparateLightTheme,
    terminalColorOverrides: settings.terminalColorOverrides,
    terminalColorOverridesLight: settings.terminalColorOverridesLight,
    terminalPluginPalettes: settings.terminalPluginPalettes ?? []
  }
  let next: Partial<GlobalSettings> = {}
  for (const theme of appSlots) {
    next = { ...next, ...pluginAppThemeSlotUpdate(theme.base, theme.id) }
  }
  if (dark !== currentlyDark) {
    next.theme = dark ? 'dark' : 'light'
  }
  next = { ...next, ...(icon ? { pluginIconTheme: icon.id } : {}) }
  if (ownTerminals.length === 0) {
    next = { ...next, ...replacedPackTerminalReset(settings, next, apps, terminals) }
  }
  for (const theme of terminalPicks) {
    next = { ...next, ...terminalThemeUpdate({ ...settings, ...next }, theme, dark, terminals) }
  }
  await updateSettings(next)
  const shown = appSlots.find((theme) => (theme.base === 'dark') === dark)
  const label = shown
    ? shownLabel(
        shown,
        apps.filter((theme) => theme.base === shown.base)
      )
    : icon
      ? shownLabel(icon, icons)
      : terminalPicks[0]
        ? shownLabel(terminalPicks[0], terminals, BUILTIN_TERMINAL_THEME_NAMES)
        : ''
  showThemeAppliedToast(
    translate('auto.components.settings.pluginThemeApply.nowUsing', 'Now using {{value0}}', {
      value0: label
    }),
    {
      label: translate('auto.components.settings.pluginThemeApply.switchBack', 'Switch back'),
      onClick: () => void useAppStore.getState().updateSettings(previous)
    },
    takeWallpaperHint(shown)
  )
  return true
}
