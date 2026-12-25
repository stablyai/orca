import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { pluginManifestSchema } from '../../../shared/plugins/manifest/plugin-manifest'
import { PluginContentVerifier } from '../artifacts/plugin-content-integrity'
import type { ValidDiscoveredPlugin } from '../discovery/plugin-discovery'
import { createPluginMotionPresetRegistry } from './plugin-motion-preset-registry'

const roots: string[] = []

async function tempRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'orca-motion-registry-'))
  roots.push(root)
  return root
}

function plugin(
  rootDir: string,
  motionPresets: { id: string; title: string; path: string }[]
): ValidDiscoveredPlugin {
  return {
    pluginKey: 'samples.demo',
    rootDir,
    manifest: pluginManifestSchema.parse({
      manifestVersion: 2,
      execution: 'data',
      id: 'demo',
      publisher: 'samples',
      name: 'Demo',
      version: '1.0.0',
      engines: { orca: '>=1.4.292' },
      contributes: { motionPresets }
    }),
    consentFingerprint: 'fp',
    contentHash: null,
    isDev: false
  }
}

async function writeArtifact(
  rootDir: string,
  path: string,
  presetIds: readonly string[]
): Promise<void> {
  const file = join(rootDir, ...path.split('/'))
  await mkdir(dirname(file), { recursive: true })
  await writeFile(
    file,
    JSON.stringify({
      schemaVersion: 1,
      presets: presetIds.map((id) => ({
        id,
        title: id,
        targets: ['rightSidebar.activityBar'],
        events: { switch: { kind: 'fade' } }
      }))
    })
  )
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

describe('plugin motion preset registry', () => {
  it('publishes every preset in an artifact with plugin-namespaced ids', async () => {
    const root = await tempRoot()
    await writeArtifact(root, 'motion/pack.json', ['alpha', 'beta'])
    const registry = createPluginMotionPresetRegistry(new PluginContentVerifier())

    await registry.reconcile(
      [plugin(root, [{ id: 'pack', title: 'Pack', path: 'motion/pack.json' }])],
      () => true
    )

    const entries = registry.list()
    expect(entries.map((entry) => entry.id)).toEqual([
      'plugin:samples.demo/alpha',
      'plugin:samples.demo/beta'
    ])
    expect(entries[0]).toMatchObject({
      pluginKey: 'samples.demo',
      pluginName: 'Demo',
      label: 'alpha',
      targets: ['rightSidebar.activityBar'],
      events: { switch: { kind: 'fade' } }
    })
    expect(entries[0]?.revision).toMatch(/^[0-9a-f]{32}$/)
    expect(registry.error('samples.demo')).toBeNull()
  })

  it('drops a disabled or unapproved plugin from the catalog', async () => {
    const root = await tempRoot()
    await writeArtifact(root, 'motion/pack.json', ['alpha'])
    const discovered = [plugin(root, [{ id: 'pack', title: 'Pack', path: 'motion/pack.json' }])]
    const registry = createPluginMotionPresetRegistry(new PluginContentVerifier())

    await registry.reconcile(discovered, () => true)
    expect(registry.list()).toHaveLength(1)
    await registry.reconcile(discovered, () => false)
    expect(registry.list()).toEqual([])
  })

  it('isolates an unreadable artifact as a plugin error instead of crashing', async () => {
    const root = await tempRoot()
    const file = join(root, 'motion', 'pack.json')
    await mkdir(dirname(file), { recursive: true })
    await writeFile(file, '{')
    const registry = createPluginMotionPresetRegistry(new PluginContentVerifier())

    await registry.reconcile(
      [plugin(root, [{ id: 'pack', title: 'Pack', path: 'motion/pack.json' }])],
      () => true
    )

    expect(registry.list()).toEqual([])
    expect(registry.error('samples.demo')).toContain('motion preset "pack" is invalid')
  })

  it('limits a plugin to 16 motion presets across all of its files', async () => {
    const root = await tempRoot()
    await writeArtifact(
      root,
      'motion/a.json',
      Array.from({ length: 9 }, (_, index) => `a${index}`)
    )
    await writeArtifact(
      root,
      'motion/b.json',
      Array.from({ length: 9 }, (_, index) => `b${index}`)
    )
    const registry = createPluginMotionPresetRegistry(new PluginContentVerifier())

    await registry.reconcile(
      [
        plugin(root, [
          { id: 'a', title: 'A', path: 'motion/a.json' },
          { id: 'b', title: 'B', path: 'motion/b.json' }
        ])
      ],
      () => true
    )

    expect(registry.list()).toEqual([])
    expect(registry.error('samples.demo')).toContain('at most 16 motion presets')
  })

  it('rejects duplicate preset ids across files in one plugin', async () => {
    const root = await tempRoot()
    await writeArtifact(root, 'motion/a.json', ['same'])
    await writeArtifact(root, 'motion/b.json', ['same'])
    const registry = createPluginMotionPresetRegistry(new PluginContentVerifier())

    await registry.reconcile(
      [
        plugin(root, [
          { id: 'a', title: 'A', path: 'motion/a.json' },
          { id: 'b', title: 'B', path: 'motion/b.json' }
        ])
      ],
      () => true
    )

    expect(registry.list()).toEqual([])
    expect(registry.error('samples.demo')).toContain('duplicate motion preset id')
  })
})
