import { describe, expect, it } from 'vitest'
import { resolveEffectiveTerminalAppearance } from '@/lib/terminal/appearance/terminal-theme'
import { isTerminalBackgroundLight } from '../../../../shared/terminal-themes/terminal-title-contrast'
import { resolveQuiboTerminalPaneSettings } from './quibo-terminal-pane-settings'

const base = {
  theme: 'light' as const,
  terminalThemeDark: 'Ghostty Default Style Dark',
  terminalThemeLight: 'Builtin Tango Light',
  terminalUseSeparateLightTheme: true,
  terminalCustomThemes: [],
  terminalDividerColorDark: '',
  terminalDividerColorLight: ''
}

function appearanceFor(
  storeTheme: 'system' | 'dark' | 'light',
  useQuiboShell: boolean,
  systemPrefersDark: boolean
) {
  const settings = resolveQuiboTerminalPaneSettings({ ...base, theme: storeTheme }, useQuiboShell)
  if (!settings) {
    throw new Error('expected settings')
  }
  return resolveEffectiveTerminalAppearance(settings, systemPrefersDark, null)
}

describe('resolveQuiboTerminalPaneSettings', () => {
  it('keeps the Agents terminal dark when Quibo shell settings are light', () => {
    const appearance = appearanceFor('light', true, false)
    expect(appearance.mode).toBe('dark')
    expect(appearance.theme?.background).toBe('#282c34')
    expect(isTerminalBackgroundLight(appearance.theme?.background, { appSurface: 'dark' })).toBe(
      false
    )
  })

  it('keeps the Agents terminal dark when Quibo shell follows a light system preference', () => {
    const appearance = appearanceFor('system', true, false)
    expect(appearance.mode).toBe('dark')
    expect(appearance.theme?.background).toBe('#282c34')
  })

  it('still uses the light terminal palette outside Quibo shell', () => {
    const appearance = appearanceFor('light', false, false)
    expect(appearance.mode).toBe('light')
    expect(appearance.theme?.background).toBe('#ffffff')
  })
})
