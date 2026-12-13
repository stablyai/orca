import { describe, expect, it, vi } from 'vitest'
import type { PaneManager } from '@/lib/pane-manager/pane-manager'
import { createGlobalSettingsFixture } from '../../../../../shared/settings/global-settings-test-fixture'
import {
  DEFAULT_TERMINAL_THEME_DARK,
  DEFAULT_TERMINAL_THEME_LIGHT
} from '../../../../../shared/terminal-themes/terminal-theme-defaults'
import { applyTerminalAppearance } from '../appearance/terminal-appearance'
import type { PtyTransport } from '../pty-transport/pty-transport-types'
import {
  maybePushMode2031Flip,
  resolveEffectiveTerminalColorSchemeMode
} from './terminal-mode-2031-replies'

function createFakePaneManager(): { manager: PaneManager } {
  const options: Record<string, unknown> = {}
  const pane = {
    id: 1,
    leafId: 'leaf-1',
    terminal: {
      cols: 80,
      rows: 24,
      options
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: applyTerminalAppearance only calls these PaneManager methods and reads pane.id/leafId/terminal.options.
  const manager = {
    setPaneStyleOptions: vi.fn(),
    getPanes: () => [pane],
    setPaneLigaturesEnabled: vi.fn(),
    setPaneInlineImagesEnabled: vi.fn(),
    fitPane: vi.fn()
  } as unknown as PaneManager
  return { manager }
}

function createFakeTransport(sent: string[]): PtyTransport {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: applyTerminalAppearance and maybePushMode2031Flip only call these PtyTransport methods.
  return {
    isConnected: () => true,
    sendInputImmediate: (data: string) => {
      sent.push(data)
      return true
    },
    getPtyId: () => 'pty-1',
    resize: vi.fn()
  } as unknown as PtyTransport
}

describe('resolveEffectiveTerminalColorSchemeMode and applyTerminalAppearance mode 2031 polarity', () => {
  it('tracks terminal luminance polarity across terminalUseSeparateLightTheme and theme changes', () => {
    const lightAppDarkTerminal = createGlobalSettingsFixture({
      theme: 'light',
      terminalThemeDark: DEFAULT_TERMINAL_THEME_DARK,
      terminalThemeLight: DEFAULT_TERMINAL_THEME_LIGHT,
      terminalUseSeparateLightTheme: false
    })
    expect(resolveEffectiveTerminalColorSchemeMode(lightAppDarkTerminal, false)).toBe('dark')

    const lightAppLightTerminal = createGlobalSettingsFixture({
      theme: 'light',
      terminalThemeDark: DEFAULT_TERMINAL_THEME_DARK,
      terminalThemeLight: DEFAULT_TERMINAL_THEME_LIGHT,
      terminalUseSeparateLightTheme: true
    })
    expect(resolveEffectiveTerminalColorSchemeMode(lightAppLightTerminal, false)).toBe('light')

    const darkAppLightTerminal = createGlobalSettingsFixture({
      theme: 'dark',
      terminalThemeDark: DEFAULT_TERMINAL_THEME_LIGHT,
      terminalThemeLight: DEFAULT_TERMINAL_THEME_LIGHT,
      terminalUseSeparateLightTheme: false
    })
    expect(resolveEffectiveTerminalColorSchemeMode(darkAppLightTerminal, true)).toBe('light')
  })

  it('pushes mode 2031 notifications when toggling terminalUseSeparateLightTheme in light mode, and stays silent when dark terminal does not flip', () => {
    const { manager } = createFakePaneManager()
    const sent: string[] = []
    const transport = createFakeTransport(sent)
    const paneTransports = new Map<number, PtyTransport>([[1, transport]])
    const paneMode2031 = new Map<number, boolean>([[1, true]])
    // Pane subscribed while in dark mode with Match dark mode enabled (dark terminal).
    const darkMatchSettings = createGlobalSettingsFixture({
      theme: 'dark',
      terminalThemeDark: DEFAULT_TERMINAL_THEME_DARK,
      terminalThemeLight: DEFAULT_TERMINAL_THEME_LIGHT,
      terminalUseSeparateLightTheme: false
    })
    const paneLastThemeMode = new Map<number, 'dark' | 'light'>([
      [1, resolveEffectiveTerminalColorSchemeMode(darkMatchSettings, true)]
    ])

    // Switching app to Light while Match dark mode stays ON keeps the terminal dark -> no spurious light flip.
    const lightMatchSettings = createGlobalSettingsFixture({
      theme: 'light',
      terminalThemeDark: DEFAULT_TERMINAL_THEME_DARK,
      terminalThemeLight: DEFAULT_TERMINAL_THEME_LIGHT,
      terminalUseSeparateLightTheme: false
    })
    applyTerminalAppearance(
      manager,
      lightMatchSettings,
      false,
      paneTransports,
      'false',
      paneMode2031,
      paneLastThemeMode
    )
    expect(sent).toEqual([])

    // Turning Match dark mode OFF switches the terminal from dark to light -> emits CSI ?997;2n.
    const lightSeparateSettings = createGlobalSettingsFixture({
      theme: 'light',
      terminalThemeDark: DEFAULT_TERMINAL_THEME_DARK,
      terminalThemeLight: DEFAULT_TERMINAL_THEME_LIGHT,
      terminalUseSeparateLightTheme: true
    })
    applyTerminalAppearance(
      manager,
      lightSeparateSettings,
      false,
      paneTransports,
      'false',
      paneMode2031,
      paneLastThemeMode
    )
    expect(sent).toEqual(['\x1b[?997;2n'])

    // Turning Match dark mode back ON switches the terminal back to dark -> emits CSI ?997;1n.
    applyTerminalAppearance(
      manager,
      lightMatchSettings,
      false,
      paneTransports,
      'false',
      paneMode2031,
      paneLastThemeMode
    )
    expect(sent).toEqual(['\x1b[?997;2n', '\x1b[?997;1n'])

    // Unrelated no-op reapply does not duplicate notifications.
    expect(maybePushMode2031Flip(1, 'dark', transport, paneMode2031, paneLastThemeMode)).toBe(false)
    expect(sent).toEqual(['\x1b[?997;2n', '\x1b[?997;1n'])
  })
})
