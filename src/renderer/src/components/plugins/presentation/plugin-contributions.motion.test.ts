import { describe, expect, it } from 'vitest'
import { pluginManifestSchema } from '#shared/plugins/manifest/plugin-manifest'
import { describePluginContributions, manifestContributionSource } from './plugin-contributions'

describe('manifest contribution source: motion presets', () => {
  it('shows manifest motion presets while a plugin is off, uninstalled or under review', () => {
    const manifest = pluginManifestSchema.parse({
      manifestVersion: 2,
      execution: 'data',
      id: 'aurora-motion',
      publisher: 'samples',
      name: 'Aurora Motion',
      version: '1.0.0',
      engines: { orca: '>=1.4.292' },
      contributes: {
        motionPresets: [{ id: 'aurora', title: 'Aurora', path: 'motion/aurora.json' }]
      }
    })
    const source = manifestContributionSource(manifest)
    expect(source.motionPresets).toEqual([
      { id: 'aurora', path: 'motion/aurora.json', label: 'Aurora' }
    ])
    expect(describePluginContributions(source)[0]).toMatchObject({
      kind: 'motionPresets',
      title: 'Aurora'
    })
  })
})
