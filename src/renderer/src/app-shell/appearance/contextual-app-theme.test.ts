// @vitest-environment happy-dom
import { expect, it } from 'vitest'
import type { PluginThemeRegistration } from '../../../../shared/plugins/artifacts/plugin-theme-artifact'
import {
  applyPluginAppTheme,
  cacheStartupPluginAppTheme,
  readCachedPluginAppTheme
} from './document-theme'
import { resolveDashboardAppTheme } from './dashboard-app-theme-sync'

const anchor: PluginThemeRegistration = {
  id: 'plugin:sample.theme/anchor',
  revision: '1',
  base: 'dark',
  tokens: { '--background': '#151515', '--foreground': '#eeeeee' },
  label: 'Anchor',
  pluginKey: 'sample.theme',
  pluginName: 'Theme',
  contextRules: { anchor: 'anchor', rules: [] }
}

const variant: PluginThemeRegistration = {
  ...anchor,
  id: 'plugin:sample.theme/warm',
  contextRules: undefined
}

it('lets the dashboard follow the selected anchor’s variant without accepting a stale or foreign selection', () => {
  const other: PluginThemeRegistration = {
    ...variant,
    id: 'plugin:other.theme/warm',
    pluginKey: 'other.theme'
  }
  const light: PluginThemeRegistration = {
    ...variant,
    id: 'plugin:sample.theme/light',
    base: 'light'
  }
  const themes = [anchor, variant, other, light]
  const selection = { anchorId: anchor.id, themeId: variant.id }
  expect(resolveDashboardAppTheme(anchor, themes, selection)).toBe(variant)
  for (const invalid of [
    { ...selection, anchorId: 'plugin:sample.theme/outdated' },
    { ...selection, themeId: other.id },
    { ...selection, themeId: light.id }
  ]) {
    expect(resolveDashboardAppTheme(anchor, themes, invalid)).toBe(anchor)
  }
  expect(
    resolveDashboardAppTheme({ ...anchor, contextRules: undefined }, themes, selection)?.id
  ).toBe(anchor.id)
})

it('refreshes the cached anchor revision and keeps contextual paints out of startup storage', () => {
  const storage = window.localStorage
  storage.clear()
  try {
    cacheStartupPluginAppTheme({ ...anchor, id: 'plugin:sample.theme/previous' }, storage)
    cacheStartupPluginAppTheme(anchor, storage)
    const paint = (theme: PluginThemeRegistration) =>
      applyPluginAppTheme(theme, { storage: null, builtIns: () => ({}), probe: () => null })
    paint(variant)
    expect(readCachedPluginAppTheme(storage)).toEqual({
      id: 'plugin:sample.theme/anchor',
      revision: '1',
      base: 'dark',
      tokens: anchor.tokens
    })
    cacheStartupPluginAppTheme({ ...anchor, revision: '2' }, storage)
    paint(variant)
    expect(readCachedPluginAppTheme(storage)?.revision).toBe('2')
    cacheStartupPluginAppTheme(null, storage)
    expect(readCachedPluginAppTheme(storage)).toBeNull()
  } finally {
    applyPluginAppTheme(null, { storage: null })
    storage.clear()
  }
})
