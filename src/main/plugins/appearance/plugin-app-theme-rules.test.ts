import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { getDefaultPersistedState } from '../../../shared/orca-profiles/constants'
import type { PluginThemeRegistration } from '../../../shared/plugins/artifacts/plugin-theme-artifact'
import { pluginManifestSchema } from '../../../shared/plugins/manifest/plugin-manifest'
import type { ValidDiscoveredPlugin } from '../discovery/plugin-discovery'
import { UNSCOPED_PLUGIN_HOST_CALL } from '../workers/host-api/plugin-host-call-scope'
import { PluginAppearanceService } from './plugin-appearance-service'

function rulesFixture(folder: string) {
  const plugin: ValidDiscoveredPlugin = {
    pluginKey: 'samples.colors',
    rootDir: folder,
    manifest: pluginManifestSchema.parse({
      manifestVersion: 2,
      id: 'colors',
      name: 'Colors',
      version: '1.0.0',
      engines: { orca: '>=1.4.315' },
      execution: 'trusted-worker',
      pluginApi: 1,
      main: 'worker.js',
      capabilities: [{ kind: 'appearance:write' }],
      contributes: {
        themes: [
          { id: 'anchor', path: 'theme.json', title: 'Anchor' },
          { id: 'runtime-dark', path: 'runtime.json', title: 'Runtime' }
        ]
      }
    }),
    consentFingerprint: 'approved',
    contentHash: null,
    isDev: true
  }
  const theme: PluginThemeRegistration = {
    id: 'plugin:samples.colors/anchor',
    base: 'dark',
    tokens: { '--background': '#151515', '--foreground': '#eeeeee' },
    label: 'Anchor',
    pluginKey: plugin.pluginKey,
    pluginName: 'Colors',
    revision: 'current'
  }
  let approved = true
  const newService = (
    options: Partial<ConstructorParameters<typeof PluginAppearanceService>[0]> = {}
  ) =>
    new PluginAppearanceService({
      pluginsDataDir: folder,
      approved: () => (approved ? plugin : null),
      settings: {
        getSettings: () => getDefaultPersistedState(folder).settings,
        updateSettings: () => {
          throw new Error('Contextual rules must not write settings')
        }
      },
      changed: () => {},
      warn: (_key, message) => {
        throw new Error(message)
      },
      ...options
    })
  return {
    plugin,
    theme,
    newService,
    revoke: () => {
      approved = false
    },
    grant: () => {
      approved = true
    }
  }
}

it('persists rules only for owned themes and hides them if approval is revoked', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'orca-app-theme-rules-'))
  const { plugin, theme, newService, revoke, grant } = rulesFixture(folder)
  try {
    const service = newService()
    const config = { anchor: 'anchor', rules: [] }
    const revision = service.read().revision
    await service.setAppThemeRules(plugin.pluginKey, config, UNSCOPED_PLUGIN_HOST_CALL)
    expect(service.read().revision).toBe(revision)
    await expect(
      service.setAppThemeRules(
        plugin.pluginKey,
        { ...config, fallback: 'plugin:someone.else/blue' },
        UNSCOPED_PLUGIN_HOST_CALL
      )
    ).rejects.toThrow('need app themes declared by this plugin')
    let scopeChecks = 0
    await expect(
      service.setAppThemeRules(
        plugin.pluginKey,
        { ...config, fallback: 'anchor' },
        {
          assertActive: () => {
            if (++scopeChecks === 2) {
              throw new Error('approval revoked')
            }
          }
        }
      )
    ).rejects.toThrow('approval revoked')

    const reloaded = newService()
    await reloaded.reconcile([plugin])
    expect(reloaded.overlayAppThemes([theme])[0]?.contextRules).toEqual(config)
    revoke()
    expect(reloaded.overlayAppThemes([theme])[0]?.contextRules).toBeUndefined()
    grant()
    await reloaded.setAppThemeRules(plugin.pluginKey, null, UNSCOPED_PLUGIN_HOST_CALL)
    const cleared = newService()
    await cleared.reconcile([plugin])
    expect(cleared.overlayAppThemes([theme])[0]?.contextRules).toBeUndefined()
  } finally {
    rmSync(folder, { force: true, recursive: true })
  }
})

it('persists a clear even when a previous load could not read the file', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'orca-app-theme-clear-'))
  const { plugin, theme, newService } = rulesFixture(folder)
  try {
    await newService().setAppThemeRules(
      plugin.pluginKey,
      { anchor: 'anchor', rules: [] },
      UNSCOPED_PLUGIN_HOST_CALL
    )
    const file = join(folder, plugin.pluginKey, 'app-theme-rules.json')
    const parked = join(folder, 'parked.json')
    renameSync(file, parked)
    mkdirSync(file)
    const service = newService({ warn: () => {} })
    await service.reconcile([plugin])
    rmSync(file, { recursive: true })
    renameSync(parked, file)

    await service.setAppThemeRules(plugin.pluginKey, null, UNSCOPED_PLUGIN_HOST_CALL)
    expect(readFileSync(file, 'utf8')).toBe('null')
    const reloaded = newService()
    await reloaded.reconcile([plugin])
    expect(reloaded.overlayAppThemes([theme])[0]?.contextRules).toBeUndefined()
  } finally {
    rmSync(folder, { force: true, recursive: true })
  }
})

it('reloads saved rules on the next reconcile after a failed read', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'orca-app-theme-retry-'))
  const { plugin, theme, newService } = rulesFixture(folder)
  try {
    const config = { anchor: 'anchor', rules: [] }
    await newService().setAppThemeRules(plugin.pluginKey, config, UNSCOPED_PLUGIN_HOST_CALL)
    const file = join(folder, plugin.pluginKey, 'app-theme-rules.json')
    const parked = join(folder, 'parked.json')
    renameSync(file, parked)
    mkdirSync(file)
    const warnings: string[] = []
    const service = newService({ warn: (_key, message) => warnings.push(message) })
    await service.reconcile([plugin])
    expect(warnings).toHaveLength(1)
    expect(service.overlayAppThemes([theme])[0]?.contextRules).toBeUndefined()

    rmSync(file, { recursive: true })
    renameSync(parked, file)
    await service.reconcile([plugin])
    expect(service.overlayAppThemes([theme])[0]?.contextRules).toEqual(config)
  } finally {
    rmSync(folder, { force: true, recursive: true })
  }
})

it('keeps the anchor rules on the runtime registration that replaces its declared theme', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'orca-app-theme-overlay-'))
  const { plugin, theme, newService } = rulesFixture(folder)
  try {
    let settings = getDefaultPersistedState(folder).settings
    const service = newService({
      settings: {
        getSettings: () => settings,
        updateSettings: (updates) => {
          settings = { ...settings, ...updates }
        }
      }
    })
    service.apply(
      plugin.pluginKey,
      {
        expectedRevision: service.read().revision,
        app: JSON.stringify({
          base: 'dark',
          tokens: { '--background': '#202020', '--foreground': '#eeeeee' }
        }),
        terminal: JSON.stringify({
          schemaVersion: 1,
          mode: 'dark',
          terminal: { background: '#202020', foreground: '#eeeeee', red: '#ee2222' }
        })
      },
      UNSCOPED_PLUGIN_HOST_CALL
    )
    const rules = { anchor: 'runtime-dark', fallback: 'anchor', rules: [] }
    await service.setAppThemeRules(plugin.pluginKey, rules, UNSCOPED_PLUGIN_HOST_CALL)
    const registered = service
      .overlayAppThemes([theme, { ...theme, id: 'plugin:samples.colors/runtime-dark' }])
      .filter((entry) => entry.id === 'plugin:samples.colors/runtime-dark')
    expect(registered).toHaveLength(1)
    expect(registered[0]?.tokens['--background']).toBe('#202020')
    expect(registered[0]?.contextRules).toEqual(rules)
  } finally {
    rmSync(folder, { force: true, recursive: true })
  }
})
