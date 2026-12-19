import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { pluginManifestSchema } from '../../../shared/plugins/manifest/plugin-manifest'
import type { ValidDiscoveredPlugin } from '../discovery/plugin-discovery'
import { PluginAppThemeRulesStore } from './plugin-app-theme-rules-store'

const { restrictWindowsDirectoryAsync } = vi.hoisted(() => ({
  restrictWindowsDirectoryAsync: vi.fn(async () => false)
}))
vi.mock('../../../shared/secure-storage/secure-path-windows-acl', () => ({
  restrictWindowsDirectoryAsync
}))

const originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform')!

afterEach(() => {
  Object.defineProperty(process, 'platform', originalPlatform)
})

it('does not publish rules when the Windows directory ACL cannot be applied', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'orca-app-theme-acl-'))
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
      contributes: { themes: [{ id: 'anchor', path: 'theme.json', title: 'Anchor' }] }
    }),
    consentFingerprint: 'approved',
    contentHash: null,
    isDev: true
  }
  try {
    Object.defineProperty(process, 'platform', { configurable: true, value: 'win32' })
    const store = new PluginAppThemeRulesStore({
      pluginsDataDir: folder,
      approved: () => plugin,
      warn: () => {}
    })

    await expect(
      store.set(plugin.pluginKey, { anchor: 'anchor', rules: [] }, () => {})
    ).rejects.toThrow('directory ACL failed')
    expect(restrictWindowsDirectoryAsync).toHaveBeenCalledWith(join(folder, plugin.pluginKey))
    expect(existsSync(join(folder, plugin.pluginKey, 'app-theme-rules.json'))).toBe(false)
  } finally {
    rmSync(folder, { force: true, recursive: true })
  }
})
