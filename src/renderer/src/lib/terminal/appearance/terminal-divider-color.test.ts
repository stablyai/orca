import { describe, expect, it } from 'vitest'
import {
  DEFAULT_TERMINAL_DIVIDER_DARK,
  DEFAULT_TERMINAL_DIVIDER_LIGHT,
  resolveEffectiveTerminalAppearance
} from './terminal-theme'
import { terminalDividerColors } from '../../../components/terminal-pane/appearance/resolve-terminal-pane-appearance'

const base: Parameters<typeof resolveEffectiveTerminalAppearance>[0] = {
  theme: 'dark',
  terminalThemeDark: 'Ghostty Default Style Dark',
  terminalThemeLight: 'Builtin Tango Light',
  terminalUseSeparateLightTheme: true,
  terminalCustomThemes: [],
  terminalDividerColorDark: '',
  terminalDividerColorLight: ''
}

function dividerColor(overrides: Partial<typeof base>, systemPrefersDark = true): string {
  return resolveEffectiveTerminalAppearance({ ...base, ...overrides }, systemPrefersDark, null)
    .dividerColor
}

describe('terminal divider color', () => {
  it('keeps a valid custom color for the active variant', () => {
    expect(dividerColor({ terminalDividerColorDark: ' #ff0000 ' })).toBe('#ff0000')
    expect(dividerColor({ theme: 'light', terminalDividerColorLight: '#00ff00' }, false)).toBe(
      '#00ff00'
    )
  })

  it('falls back to the mode default for an empty or half-typed color', () => {
    expect(dividerColor({ terminalDividerColorDark: '' })).toBe(DEFAULT_TERMINAL_DIVIDER_DARK)
    expect(dividerColor({ terminalDividerColorDark: '#f' })).toBe(DEFAULT_TERMINAL_DIVIDER_DARK)
    expect(dividerColor({ theme: 'light', terminalDividerColorLight: '#12' }, false)).toBe(
      DEFAULT_TERMINAL_DIVIDER_LIGHT
    )
  })

  it('uses the dark divider when light mode matches dark', () => {
    expect(
      dividerColor(
        {
          theme: 'light',
          terminalUseSeparateLightTheme: false,
          terminalDividerColorDark: '#111111',
          terminalDividerColorLight: '#eeeeee'
        },
        false
      )
    ).toBe('#111111')
  })

  it('strengthens the line toward the contrast color on hover and drag', () => {
    expect(
      terminalDividerColors({ dividerColor: '#3f3f46', mode: 'dark', forcedColors: false })
    ).toEqual({
      '--orca-terminal-divider-color': '#3f3f46',
      '--orca-terminal-divider-color-strong': 'color-mix(in srgb, white 40%, #3f3f46)'
    })
    expect(
      terminalDividerColors({ dividerColor: '#d4d4d8', mode: 'light', forcedColors: false })[
        '--orca-terminal-divider-color-strong'
      ]
    ).toBe('color-mix(in srgb, black 40%, #d4d4d8)')
  })

  it('paints system colors in every state under forced colors', () => {
    expect(
      terminalDividerColors({ dividerColor: '#000000', mode: 'dark', forcedColors: true })
    ).toEqual({
      '--orca-terminal-divider-color': 'CanvasText',
      '--orca-terminal-divider-color-strong': 'Highlight'
    })
  })
})
