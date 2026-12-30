import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { pluginManifestSchema } from '#shared/plugins/manifest/plugin-manifest'
import type { Store } from '../../persistence/loading-store/store'
import type { ValidDiscoveredPlugin } from '../discovery/plugin-discovery'
import type { PluginService } from '../plugin-service'
import { applyPluginEnablement } from './plugin-enablement'

const roots: string[] = []

async function tempRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'orca-motion-enable-'))
  roots.push(root)
  return root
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

function motionPlugin(rootDir: string): ValidDiscoveredPlugin {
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
      contributes: {
        motionPresets: [
          { id: 'a', title: 'A', path: 'motion/a.json' },
          { id: 'b', title: 'B', path: 'motion/b.json' }
        ]
      }
    }),
    consentFingerprint: 'fp',
    contentHash: null,
    isDev: false
  }
}

function enablementDeps(plugin: ValidDiscoveredPlugin): {
  store: Store
  pluginService: PluginService
} {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the test stops before any store or service member is read.
  const store = {
    getSettings: vi.fn(),
    updateSettings: vi.fn()
  } as unknown as Store
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only findValidPlugin is reached before validation throws.
  const pluginService = {
    findValidPlugin: vi.fn(() => plugin),
    activationState: vi.fn(() => 'approved'),
    reconcileActivationState: vi.fn()
  } as unknown as PluginService
  return { store, pluginService }
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

describe('motion preset set validation before enabling', () => {
  it('rejects enabling a plugin whose combined files exceed 16 presets', async () => {
    const root = await tempRoot()
    await writeArtifact(
      root,
      'motion/a.json',
      Array.from({ length: 9 }, (_, i) => `a${i}`)
    )
    await writeArtifact(
      root,
      'motion/b.json',
      Array.from({ length: 8 }, (_, i) => `b${i}`)
    )
    const plugin = motionPlugin(root)
    const { store, pluginService } = enablementDeps(plugin)

    await expect(
      applyPluginEnablement({ store, pluginService, pluginKey: plugin.pluginKey, enabled: true })
    ).rejects.toThrow(
      'cannot enable samples.demo: a plugin may publish at most 16 motion presets (found 17)'
    )
    expect(store.updateSettings).not.toHaveBeenCalled()
    expect(pluginService.reconcileActivationState).not.toHaveBeenCalled()
  })

  it('rejects duplicate preset ids across files before enabling', async () => {
    const root = await tempRoot()
    await writeArtifact(root, 'motion/a.json', ['same'])
    await writeArtifact(root, 'motion/b.json', ['same'])
    const plugin = motionPlugin(root)
    const { store, pluginService } = enablementDeps(plugin)

    await expect(
      applyPluginEnablement({ store, pluginService, pluginKey: plugin.pluginKey, enabled: true })
    ).rejects.toThrow(
      'cannot enable samples.demo: duplicate motion preset id "same" (motion/a.json, motion/b.json)'
    )
    expect(store.updateSettings).not.toHaveBeenCalled()
  })
})
