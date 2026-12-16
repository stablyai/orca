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
import {
  PLUGIN_THEME_MAX_BYTES,
  PLUGIN_VM_RECIPE_MAX_BYTES
} from '../../../main/plugins/artifacts/plugin-artifact-validation'
import { readContainedPluginArtifactText } from '../../../main/plugins/artifacts/plugin-contained-artifact'
import { parsePluginAppThemeArtifact } from '../../../shared/plugins/artifacts/plugin-theme-artifact'
import { parsePluginVmRecipeArtifact } from '../../../shared/plugins/artifacts/plugin-vm-recipe-artifact'
import { createPluginFromTemplate } from './plugin-create'
import type { PluginTemplateName } from './plugin-template-names'
import { validatePluginTarget } from './plugin-folder-validation'

let root: string

async function pluginFromTemplate(template: PluginTemplateName): Promise<string> {
  const dir = join(root, template)
  await createPluginFromTemplate({ dir, template, publisher: 'acme' })
  return dir
}

async function addByteOrderMark(path: string): Promise<void> {
  await writeFile(path, `\uFEFF${await readFile(path, 'utf8')}`)
}

async function panelWithBomManifest(): Promise<string> {
  const dir = await pluginFromTemplate('panel')
  await addByteOrderMark(join(dir, 'orca-plugin.json'))
  return dir
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'orca-plugin-bom-'))
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

it('loads and validates an orca-plugin.json saved with a UTF-8 BOM', async () => {
  const dir = await panelWithBomManifest()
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
  const dir = await panelWithBomManifest()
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

// Why both: Orca reads these files, but `orca plugin validate` still rejects them for older releases.
it('validates a theme saved with a UTF-8 BOM as an error but reads it at runtime', async () => {
  const dir = await pluginFromTemplate('theme')
  await addByteOrderMark(join(dir, 'themes', 'dark.json'))

  const report = await validatePluginTarget(dir)
  expect(report.valid).toBe(false)
  expect(report.errors).toEqual([expect.stringContaining('(themes/dark.json): ')])
  const text = await readContainedPluginArtifactText(
    dir,
    'themes/dark.json',
    PLUGIN_THEME_MAX_BYTES
  )
  expect(parsePluginAppThemeArtifact(text).base).toBe('dark')
})

it('validates a VM recipe saved with a UTF-8 BOM as an error but reads it at runtime', async () => {
  const dir = await pluginFromTemplate('theme')
  const manifestPath = join(dir, 'orca-plugin.json')
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
  manifest.execution = 'declarative'
  manifest.contributes.vmRecipes = [{ path: 'cloud.json' }]
  await writeFile(manifestPath, JSON.stringify(manifest))
  const recipe = { schemaVersion: 1, id: 'cloud', name: 'Cloud', create: 'create' }
  await writeFile(join(dir, 'cloud.json'), `\uFEFF${JSON.stringify(recipe)}`)

  const report = await validatePluginTarget(dir)
  expect(report.valid).toBe(false)
  expect(report.errors).toEqual([
    expect.stringMatching(/^contributes\.vmRecipes \(cloud\.json\): .*without BOM/)
  ])
  const text = await readContainedPluginArtifactText(dir, 'cloud.json', PLUGIN_VM_RECIPE_MAX_BYTES)
  expect(parsePluginVmRecipeArtifact(text).id).toBe('cloud')
})
