import { describe, expect, it } from 'vitest'
import { pluginInUse } from './use-plugin-in-use'

const baseSettings: Parameters<typeof pluginInUse>[1] = {
  pluginAppThemeDark: null,
  pluginAppThemeLight: null,
  pluginIconTheme: null,
  terminalThemeDark: '',
  terminalThemeLight: '',
  terminalUseSeparateLightTheme: false,
  uiLanguage: 'en',
  motionPresetByTarget: {}
}

const motionPreset = {
  pluginKey: 'samples.demo',
  id: 'plugin:samples.demo/aurora' as const,
  targets: ['rightSidebar.activityBar'] as const
}

const emptyRegistered = {
  appThemes: [],
  terminalThemes: [],
  iconThemes: [],
  motionPresets: [],
  languagePacks: []
}

describe('pluginInUse', () => {
  it('returns null for an unchosen motion-only plugin, hiding an inert Use action', () => {
    expect(
      pluginInUse('samples.demo', baseSettings, {
        ...emptyRegistered,
        motionPresets: [motionPreset]
      })
    ).toBeNull()
  })

  it('reports a chosen motion-only preset as in use', () => {
    expect(
      pluginInUse(
        'samples.demo',
        {
          ...baseSettings,
          motionPresetByTarget: { 'rightSidebar.activityBar': motionPreset.id }
        },
        { ...emptyRegistered, motionPresets: [motionPreset] }
      )
    ).toEqual({ kind: 'in-use', slot: null })
  })

  it('keeps a usable language pack available when the plugin also has motion presets', () => {
    const pack = {
      id: 'plugin:samples.demo/fr' as const,
      resourceLanguage: 'fr',
      pluginKey: 'samples.demo',
      locale: 'fr',
      catalog: {},
      coverage: 90
    }
    expect(
      pluginInUse('samples.demo', baseSettings, {
        ...emptyRegistered,
        motionPresets: [motionPreset],
        languagePacks: [pack]
      })
    ).toEqual({ kind: 'available', languagePack: pack })
  })
})
