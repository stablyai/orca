import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { getDefaultPersistedState } from '../../../shared/orca-profiles/constants'
import type { PluginThemeRegistration } from '../../../shared/plugins/artifacts/plugin-theme-artifact'
import { pluginManifestSchema } from '../../../shared/plugins/manifest/plugin-manifest'
import type { ValidDiscoveredPlugin } from '../discovery/plugin-discovery'
import { UNSCOPED_PLUGIN_HOST_CALL } from '../workers/host-api/plugin-host-call-scope'
import { PluginAppearanceService } from './plugin-appearance-service'

it('persists rules only for owned themes and hides them if approval is revoked', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'orca-app-theme-rules-'))
  const plugin: ValidDiscoveredPlugin = {
    pluginKey: 'samples.colors',
    rootDir: folder,
    manifest: pluginManifestSchema.parse({
      manifestVersion: 2,
      id: 'colors',
      name: 'Colors',
      version: '1.0.0',
      engines: { orca: '>=1.4.308' },
      execution: 'trusted-worker',
      pluginApi: 1,
      main: 'worker.js',
      capabilities: [{ kind: 'appearance:write' }],
      contributes: { themes: [{ id: 'anchor', path: 'theme.json', title: 'Anchor' }] }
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
  const newService = () =>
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
      }
    })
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
    approved = false
    expect(reloaded.overlayAppThemes([theme])[0]?.contextRules).toBeUndefined()
    approved = true
    await reloaded.setAppThemeRules(plugin.pluginKey, null, UNSCOPED_PLUGIN_HOST_CALL)
    const cleared = newService()
    await cleared.reconcile([plugin])
    expect(cleared.overlayAppThemes([theme])[0]?.contextRules).toBeUndefined()
  } finally {
    rmSync(folder, { force: true, recursive: true })
  }
})
