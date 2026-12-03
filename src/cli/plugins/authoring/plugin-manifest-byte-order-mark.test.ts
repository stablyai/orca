import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import {
  discoverPlugins,
  isInvalidDiscoveredPlugin
} from '../../../main/plugins/discovery/plugin-discovery'
import { pluginCatalogReleaseForHead } from '../../../main/plugins/catalog/plugin-catalog-release-entry'
import { createPluginFromTemplate } from './plugin-create'
import { validatePluginTarget } from './plugin-folder-validation'

let root: string
let dir: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'orca-plugin-bom-'))
  dir = join(root, 'plugin')
  await createPluginFromTemplate({ dir, template: 'panel', publisher: 'acme' })
  const manifestPath = join(dir, 'orca-plugin.json')
  await writeFile(manifestPath, `\uFEFF${await readFile(manifestPath, 'utf8')}`)
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

it('loads and validates an orca-plugin.json saved with a UTF-8 BOM', async () => {
  const [plugin] = await discoverPlugins({
    pluginsDir: join(root, 'installed'),
    devPluginPaths: [dir],
    hostVersion: '99.0.0'
  })
  expect(plugin && !isInvalidDiscoveredPlugin(plugin)).toBe(true)
  const report = await validatePluginTarget(dir)
  expect(report.valid).toBe(false)
  expect(report.errors).toEqual([expect.stringContaining('without BOM')])
})

it('prints no catalog release entry for a committed manifest with a UTF-8 BOM', async () => {
  const git = (...args: string[]) => execFileSync('git', ['-C', dir, ...args], { stdio: 'ignore' })
  git('init', '--quiet')
  git('add', '.')
  git(
    '-c',
    'user.name=t',
    '-c',
    'user.email=t@t',
    '-c',
    'commit.gpgsign=false',
    'commit',
    '-qm',
    'bom'
  )
  const report = await pluginCatalogReleaseForHead(dir)
  expect(report.entry).toBeUndefined()
  expect(report.note).toContain('without BOM')
})
