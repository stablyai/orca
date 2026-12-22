import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { pluginManifestSchema } from '../../../shared/plugins/manifest/plugin-manifest'
import type { ValidDiscoveredPlugin } from '../discovery/plugin-discovery'
import { PluginPanelController } from './plugin-panel-controller'

const roots: string[] = []
afterEach(() => roots.splice(0).forEach((root) => rmSync(root, { recursive: true, force: true })))

function controllerWith(
  panels: Record<string, unknown>[],
  worker: { main?: string } = { main: 'worker.mjs' }
): PluginPanelController {
  const rootDir = mkdtempSync(join(tmpdir(), 'orca-mobile-panel-'))
  roots.push(rootDir)
  writeFileSync(join(rootDir, 'panel.html'), '<p>issues</p>')
  writeFileSync(join(rootDir, 'panel.js'), 'export {}')
  const plugin: ValidDiscoveredPlugin = {
    pluginKey: 'acme.issues',
    rootDir,
    manifest: pluginManifestSchema.parse({
      manifestVersion: 1,
      id: 'issues',
      publisher: 'acme',
      name: 'Issues',
      version: '1.0.0',
      engines: { orca: '>=1.4.315' },
      pluginApi: 1,
      ...worker,
      capabilities: [],
      contributes: { panels }
    }),
    consentFingerprint: 'fingerprint',
    contentHash: null,
    isDev: false
  }
  return new PluginPanelController({
    resolveApprovedPlugin: (key) => (key === plugin.pluginKey ? plugin : null),
    contentVerifier: { verify: async () => undefined },
    executeHostCall: async () => ({ ok: true, value: null }),
    log: () => () => undefined
  })
}

describe('a phone opening a plugin panel', () => {
  it('opens only an html panel whose manifest set mobile, in the shell that posts to the top window', async () => {
    const controller = controllerWith([
      { id: 'phone', title: 'Phone', entry: 'panel.html', mobile: true },
      { id: 'desk', title: 'Desk', entry: 'panel.html' },
      { id: 'tree', title: 'Tree', entry: 'panel.js', ui: 'components', mobile: true }
    ])
    const phone = await controller.open('runtime:phone', 'acme.issues', 'phone', undefined, {
      mobile: true
    })
    expect(phone?.html).toContain('<p>issues</p>')
    expect(phone?.html).toContain('"postToTop":true')
    expect(phone?.sessionToken).toEqual(expect.any(String))
    for (const refused of ['desk', 'tree', 'missing']) {
      expect(
        await controller.open('runtime:phone', 'acme.issues', refused, undefined, { mobile: true })
      ).toBeNull()
    }
    // Any other client still opens every panel, in the plain srcdoc shell.
    const desk = await controller.open('runtime:web', 'acme.issues', 'desk')
    expect(desk?.html).toContain('"postToTop":false')
  })

  it('refuses the panel of a plugin with no worker, whose network the phone could not keep closed', async () => {
    const controller = controllerWith(
      [{ id: 'phone', title: 'Phone', entry: 'panel.html', mobile: true }],
      {}
    )
    expect(
      await controller.open('runtime:phone', 'acme.issues', 'phone', undefined, { mobile: true })
    ).toBeNull()
    expect(await controller.open('runtime:web', 'acme.issues', 'phone')).not.toBeNull()
  })
})
