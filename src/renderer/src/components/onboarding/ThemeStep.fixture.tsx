import { useState } from 'react'
import { defineFixture } from '../../component-fixtures/component-fixture'
import { getDefaultSettings } from '../../../../shared/orca-profiles/constants'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import { ThemeStep } from './ThemeStep'
import { seedPluginThemes } from './onboarding-theme-fixture-themes'

function ThemeStepHarness({ initialTheme }: { initialTheme: GlobalSettings['theme'] }) {
  const [settings, setSettings] = useState<GlobalSettings>(() => ({
    ...getDefaultSettings('/Users/preview'),
    theme: initialTheme
  }))
  const [theme, setTheme] = useState(initialTheme)
  const [baseline, setBaseline] = useState<GlobalSettings | null>(settings)
  return (
    <div className="p-6">
      <ThemeStep
        theme={theme}
        onThemeChange={setTheme}
        settings={settings}
        updateSettings={async (updates) => setSettings((current) => ({ ...current, ...updates }))}
        lookBaseline={baseline}
        onLookBaselineChange={setBaseline}
      />
    </div>
  )
}

const seedWithoutGhostty = () => {
  seedPluginThemes()
  window.api.settings.previewGhosttyImport = async () => ({
    found: false,
    diff: {},
    unsupportedKeys: []
  })
}

export const darkMode = defineFixture({
  width: 1036,
  setup: seedWithoutGhostty,
  render: () => <ThemeStepHarness initialTheme="dark" />
})

export const systemNarrow = defineFixture({
  width: 760,
  setup: seedWithoutGhostty,
  render: () => <ThemeStepHarness initialTheme="system" />
})

const pickLook = (id: string) => (frame: HTMLElement) => {
  frame.querySelector<HTMLElement>(`[data-theme-look="${id}"]`)?.click()
}

export const pickedPalette = defineFixture({
  width: 1036,
  setup: seedWithoutGhostty,
  interact: pickLook('terminal:Dracula'),
  render: () => <ThemeStepHarness initialTheme="dark" />
})

export const pickedPluginLight = defineFixture({
  width: 1036,
  setup: seedWithoutGhostty,
  interact: pickLook('plugin:stablyai.orca-github-vscode-theme/github-light-default'),
  render: () => <ThemeStepHarness initialTheme="light" />
})

export const systemWithGhostty = defineFixture({
  width: 1036,
  setup: () => {
    seedPluginThemes()
    // Ghostty discovery only runs on macOS; pin the platform so non-Mac hosts capture the row too.
    if (!navigator.userAgent.includes('Mac')) {
      Object.defineProperty(navigator, 'userAgent', {
        value: `${navigator.userAgent} (Macintosh; Intel Mac OS X 14_0)`,
        configurable: true
      })
    }
    window.api.settings.previewGhosttyImport = async () => ({
      found: true,
      configPath: '/Users/preview/.config/ghostty/config',
      diff: { terminalThemeDark: 'Dracula' },
      unsupportedKeys: []
    })
  },
  render: () => <ThemeStepHarness initialTheme="system" />
})
