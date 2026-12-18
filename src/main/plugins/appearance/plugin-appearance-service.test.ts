import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { createGlobalSettingsFixture } from '../../../shared/settings/global-settings-test-fixture'
import { testPluginManifest } from '../plugin-service.test-fixture'
import { UNSCOPED_PLUGIN_HOST_CALL } from '../workers/host-api/plugin-host-call-scope'
import { PluginAppearanceService } from './plugin-appearance-service'

it('keeps both runtime palettes intact when a worker submits manifest-only composer artwork', () => {
  const rootDir = mkdtempSync(join(tmpdir(), 'orca-appearance-'))
  onTestFinished(() => rmSync(rootDir, { recursive: true, force: true }))
  const pluginKey = 'samples.appearance'
  const settings = createGlobalSettingsFixture()
  const service = new PluginAppearanceService({
    pluginsDataDir: rootDir,
    settings: {
      getSettings: () => settings,
      updateSettings: (patch) => Object.assign(settings, patch)
    },
    approved: () => ({
      pluginKey,
      rootDir,
      isDev: true,
      contentHash: null,
      consentFingerprint: '',
      manifest: testPluginManifest({ id: 'appearance' })
    }),
    changed: () => {},
    warn: () => {}
  })
  const publish = (
    base: 'dark' | 'light',
    composerDecoration?: { path: string } | { cornerPath: string }
  ) => {
    const tokens = { '--background': '#121212', '--foreground': '#eeeeee' }
    const terminal = { background: '#121212', foreground: '#eeeeee', red: '#ff0000' }
    return service.apply(
      pluginKey,
      {
        expectedRevision: service.read().revision,
        app: JSON.stringify({ base, tokens, composerDecoration }),
        terminal: JSON.stringify({ schemaVersion: 1, mode: base, terminal })
      },
      UNSCOPED_PLUGIN_HOST_CALL
    )
  }
  publish('dark')
  publish('light')
  const file = join(rootDir, pluginKey, 'appearance.json')
  const before = readFileSync(file, 'utf8')
  expect(() => publish('dark', { path: 'ridge.png' })).toThrow(
    expect.objectContaining({ code: 'invalid_params' })
  )
  expect(() => publish('light', { cornerPath: 'corner.png' })).toThrow(
    expect.objectContaining({ code: 'invalid_params' })
  )
  expect(readFileSync(file, 'utf8')).toBe(before)
})
