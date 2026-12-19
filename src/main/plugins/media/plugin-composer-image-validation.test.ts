import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { pluginManifestSchema } from '../../../shared/plugins/manifest/plugin-manifest'
import { pluginComposerImageErrors } from './plugin-composer-image-validation'

it('checks portable composer paths and reports every rejected image', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-composer-art-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const manifest = pluginManifestSchema.parse({
    manifestVersion: 2,
    id: 'winter',
    name: 'Winter',
    version: '1.0.0',
    engines: { orca: '>=1.4.300' },
    execution: 'data',
    capabilities: [],
    contributes: { themes: [{ id: 'ice', title: 'Ice', path: 'ice.json' }] }
  })
  const theme = {
    base: 'dark',
    tokens: { '--background': '#101010', '--foreground': '#fafafa' },
    composerDecoration: { cornerPath: 'images\\frost.png' }
  }
  const file = join(root, 'ice.json')
  await mkdir(join(root, 'images'))
  await writeFile(file, JSON.stringify(theme))
  // A PNG header at the maximum height, then one pixel over.
  const header = Buffer.from('89504e470d0a1a0a0000000d494844520000010000000100', 'hex')
  const corner = join(root, 'images', 'frost.png')
  await writeFile(corner, header)
  expect(await pluginComposerImageErrors(root, manifest, 'folder')).toEqual([])

  await writeFile(
    file,
    JSON.stringify({ ...theme, composerDecoration: { cornerPath: 'images/Frost.png' } })
  )
  expect(await pluginComposerImageErrors(root, manifest, 'commit')).toEqual([
    expect.stringContaining('images/Frost.png')
  ])

  header.writeUInt32BE(257, 20)
  await writeFile(corner, header)
  const composerDecoration = { ...theme.composerDecoration, path: 'missing.png' }
  await writeFile(file, JSON.stringify({ ...theme, composerDecoration }))
  expect(await pluginComposerImageErrors(root, manifest, 'commit')).toEqual(
    expect.arrayContaining([
      expect.stringContaining('2048×256'),
      expect.stringContaining('missing.png')
    ])
  )
})
