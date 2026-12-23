// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import { usePluginViewCaptureStore } from '@/store/plugins/capture/plugin-view-capture'
import { createGlobalSettingsFixture } from '../../../../shared/settings/global-settings-test-fixture'
import { MATCH_TERMINAL_APP_THEME } from '../../../../shared/plugins/appearance/plugin-theme-settings'
import { parseTerminalColor } from '../../../../shared/terminal-themes/terminal-title-contrast'
import { useAppThemePaint } from './use-app-theme-paint'

// Why: happy-dom has no canvas for the browser probe; terminal palettes are hex and rgb().
vi.mock('./plugin-theme-tokens', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  browserColorProbe: parseTerminalColor
}))

afterEach(() => {
  cleanup()
  usePluginViewCaptureStore.getState().end()
  useAppStore.setState({ settings: null })
})

const root = document.documentElement
const paintedBackground = (): string => root.style.getPropertyValue('--background')

function captureLightOverDarkMatchTerminal(separateLightTerminal: boolean) {
  useAppStore.setState({
    settings: createGlobalSettingsFixture({
      theme: 'dark',
      pluginAppThemeDark: MATCH_TERMINAL_APP_THEME,
      pluginAppThemeLight: MATCH_TERMINAL_APP_THEME,
      terminalUseSeparateLightTheme: separateLightTerminal
    })
  })
  renderHook(() => useAppThemePaint())
  const darkBackground = paintedBackground()
  expect(root.classList.contains('dark')).toBe(true)
  expect(darkBackground).not.toBe('')
  act(() => usePluginViewCaptureStore.getState().begin({ panelWidth: null, dark: false }))
  expect(root.classList.contains('dark')).toBe(false)
  return darkBackground
}

it('a light capture paints Match Terminal from the light terminal theme', () => {
  const darkBackground = captureLightOverDarkMatchTerminal(true)
  const lightBackground = parseTerminalColor(paintedBackground())
  expect(paintedBackground()).not.toBe(darkBackground)
  expect(lightBackground && Math.min(...lightBackground.slice(0, 3))).toBeGreaterThan(200)
  act(() => usePluginViewCaptureStore.getState().end())
  expect(paintedBackground()).toBe(darkBackground)
})

it('a light capture paints built-in light when the terminal has no light theme', () => {
  captureLightOverDarkMatchTerminal(false)
  expect(paintedBackground()).toBe('')
})
