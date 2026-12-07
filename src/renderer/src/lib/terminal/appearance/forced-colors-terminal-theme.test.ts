import { describe, expect, it } from 'vitest'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import {
  resolveAppearanceMinimumContrastRatio,
  resolveEffectiveTerminalAppearance,
  terminalSettingsUnderForcedColors
} from './terminal-theme'

const PLUGIN_THEME = 'plugin:acme/neon'
const settings: Parameters<typeof resolveEffectiveTerminalAppearance>[0] &
  Pick<
    GlobalSettings,
    'terminalBackgroundOpacity' | 'terminalActivePaneOpacity' | 'terminalInactivePaneOpacity'
  > = {
  theme: 'light',
  terminalThemeDark: PLUGIN_THEME,
  terminalThemeLight: PLUGIN_THEME,
  terminalUseSeparateLightTheme: true,
  terminalPluginPalettes: [
    {
      id: PLUGIN_THEME,
      colors: { background: '#ff00ff', foreground: '#00ff00', red: '#123456' }
    }
  ],
  terminalCustomThemes: [],
  terminalBackgroundOpacity: 0.6,
  terminalActivePaneOpacity: 1,
  terminalInactivePaneOpacity: 0.5,
  terminalDividerColorDark: '',
  terminalDividerColorLight: ''
}

const HIGH_CONTRAST_BLACK = {
  dark: true,
  canvas: '#000000',
  canvasText: '#ffffff',
  highlight: '#1aebff',
  highlightText: '#000000'
}

describe('terminal appearance under OS forced colors', () => {
  it('paints OS system colors over the default palette, ignoring plugin themes and the app mode', () => {
    const appearance = resolveEffectiveTerminalAppearance(settings, false, HIGH_CONTRAST_BLACK)
    expect(appearance.mode).toBe('dark')
    expect(appearance.forcedColors).toBe(true)
    expect(appearance.theme).toMatchObject({
      background: '#000000',
      foreground: '#ffffff',
      cursor: '#ffffff',
      cursorAccent: '#000000',
      selectionBackground: '#1aebff',
      selectionForeground: '#000000',
      red: '#cc6666'
    })
    expect(resolveAppearanceMinimumContrastRatio(appearance, '#000000', 1)).toBe(7)
    expect(terminalSettingsUnderForcedColors(settings, appearance)).toMatchObject({
      terminalBackgroundOpacity: undefined,
      terminalInactivePaneOpacity: 1
    })
  })

  it('leaves the selected theme alone when forced colors are off', () => {
    const appearance = resolveEffectiveTerminalAppearance(settings, false, null)
    expect(appearance.mode).toBe('light')
    expect(appearance.forcedColors).toBe(false)
    expect(appearance.theme).toMatchObject({ background: '#ff00ff', red: '#123456' })
    expect(resolveAppearanceMinimumContrastRatio(appearance, '#ff00ff', 1)).toBe(1)
    expect(terminalSettingsUnderForcedColors(settings, appearance)).toBe(settings)
  })
})
