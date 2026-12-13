import { beforeEach, expect, it, vi } from 'vitest'
import { getDefaultSettings } from '../../shared/orca-profiles/constants'
import type { GlobalSettings } from '../../shared/settings/global-settings-types'
import type { TerminalColorOverrides } from '../../shared/terminal-themes/terminal-color-overrides'
import { previewTerminalConfigImport, type TerminalConfigImporter } from './preview'

const nativeTheme = vi.hoisted(() => ({ shouldUseDarkColors: false }))
vi.mock('electron', () => ({ nativeTheme }))

const palette = { background: '#112233', foreground: '#ddeeff' }

const paletteImporter: TerminalConfigImporter<TerminalColorOverrides> = {
  appName: 'Test',
  pickerTitle: () => 'Test',
  discover: async () => ['/config'],
  load: async () => ({ config: palette, readPaths: ['/config'], firstError: null }),
  map: async (config) => ({ diff: { terminalColorOverrides: config }, unsupportedKeys: [] })
}

function settingsWith(overrides: Partial<GlobalSettings>): GlobalSettings {
  return { ...getDefaultSettings('/home/test'), theme: 'system', ...overrides }
}

function preview(settings: GlobalSettings) {
  return previewTerminalConfigImport(paletteImporter, { getSettings: () => settings })
}

beforeEach(() => {
  nativeTheme.shouldUseDarkColors = false
})

it('reports a palette already in the light slot as matching in light mode', async () => {
  const settings = settingsWith({
    terminalColorOverrides: { background: '#000000' },
    terminalColorOverridesLight: palette
  })

  expect((await preview(settings)).diff).toEqual({})
})

it('lists a palette already in the dark slot when light mode uses the light slot', async () => {
  const settings = settingsWith({ terminalColorOverrides: palette })

  expect((await preview(settings)).diff).toEqual({ terminalColorOverrides: palette })
})
