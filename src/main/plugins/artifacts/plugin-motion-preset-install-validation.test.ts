import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { pluginManifestSchema } from '#shared/plugins/manifest/plugin-manifest'
import { validatePluginInstallContent } from './plugin-artifact-validation'

const roots: string[] = []

async function tempRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'orca-motion-install-'))
  roots.push(root)
  return root
}

function manifest(motionPresets: { id: string; title: string; path: string }[]) {
  return pluginManifestSchema.parse({
    manifestVersion: 2,
    execution: 'data',
    id: 'demo',
    publisher: 'samples',
    name: 'Demo',
    version: '1.0.0',
    engines: { orca: '>=1.4.292' },
    contributes: { motionPresets }
  })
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

describe('plugin install motion preset set validation', () => {
  it('accepts valid multi-file motion presets within the combined limit', async () => {
    const root = await tempRoot()
    await writeArtifact(root, 'motion/a.json', ['alpha', 'beta'])
    await writeArtifact(root, 'motion/b.json', ['gamma'])
    const result = await validatePluginInstallContent(
      root,
      manifest([
        { id: 'a', title: 'A', path: 'motion/a.json' },
        { id: 'b', title: 'B', path: 'motion/b.json' }
      ])
    )
    expect(result).toEqual({ ok: true })
  })

  it('rejects duplicate preset ids across files before adoption', async () => {
    const root = await tempRoot()
    await writeArtifact(root, 'motion/a.json', ['same'])
    await writeArtifact(root, 'motion/b.json', ['same'])
    const result = await validatePluginInstallContent(
      root,
      manifest([
        { id: 'a', title: 'A', path: 'motion/a.json' },
        { id: 'b', title: 'B', path: 'motion/b.json' }
      ])
    )
    expect(result).toEqual({
      ok: false,
      error: 'duplicate motion preset id "same" (motion/a.json, motion/b.json)'
    })
  })

  it('rejects a plugin-wide preset total above 16 across files', async () => {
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
    const result = await validatePluginInstallContent(
      root,
      manifest([
        { id: 'a', title: 'A', path: 'motion/a.json' },
        { id: 'b', title: 'B', path: 'motion/b.json' }
      ])
    )
    expect(result).toEqual({
      ok: false,
      error: 'a plugin may publish at most 16 motion presets (found 17)'
    })
  })
})
