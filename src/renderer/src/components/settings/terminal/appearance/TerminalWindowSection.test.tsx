// @vitest-environment happy-dom

import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { getDefaultSettings } from '../../../../../../shared/orca-profiles/constants'
import type { GlobalSettings } from '../../../../../../shared/settings/global-settings-types'
import type { TerminalPluginPalette } from '../../../../../../shared/terminal-themes/terminal-color-overrides'
import { useAppStore } from '@/store/index'
import { TerminalWindowSection } from './TerminalWindowSection'

const PLUGIN_KEY = 'stablyai.orca-github-vscode-theme'
const PLUGIN_THEME = `plugin:${PLUGIN_KEY}/github-dark-high-contrast` as const

const PLUGIN_PALETTE: TerminalPluginPalette = {
  id: PLUGIN_THEME,
  colors: {
    foreground: '#f0f3f6',
    background: '#010409',
    black: '#7a828e',
    selectionBackground: '#ffffff'
  }
}

function renderSelectionBackgroundSwatch(settings: Partial<GlobalSettings>): string {
  useAppStore.setState({ settingsSearchQuery: '' })
  render(
    <TerminalWindowSection
      colorOverrideSlot="dark"
      updateSettings={() => {}}
      settings={{
        ...getDefaultSettings('/tmp'),
        terminalThemeDark: PLUGIN_THEME,
        terminalPluginPalettes: [PLUGIN_PALETTE],
        ...settings
      }}
    />
  )
  const row = screen.getByText('Selection background').closest('[data-settings-row]')
  const swatch = row?.querySelector('input[type="color"]')
  if (!(swatch instanceof HTMLInputElement)) {
    throw new Error('selection background swatch missing')
  }
  return swatch.value
}

describe('TerminalWindowSection color override swatches', () => {
  afterEach(() => {
    cleanup()
  })

  it('shows the selected theme color in an empty override swatch', () => {
    expect(renderSelectionBackgroundSwatch({})).toBe('#ffffff')
  })

  it.each([
    ['the plugin system is off', { pluginSystemEnabled: false }],
    ['the selected plugin is disabled', { disabledPlugins: [PLUGIN_KEY] }]
  ])('shows the default dark theme color when %s', (_case, settings) => {
    expect(renderSelectionBackgroundSwatch(settings)).toBe('#5a7898')
  })
})
