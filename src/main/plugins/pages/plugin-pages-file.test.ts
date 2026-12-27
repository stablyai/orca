import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import type * as FsPromises from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { pluginUpdateAccessGrowth } from '../../../shared/plugins/approval/plugin-update-access-growth'
import { pluginManifestSchema } from '../../../shared/plugins/manifest/plugin-manifest'
import { projectPluginPage } from '../../../shared/plugins/pages/plugin-pages'
import { validateDeclaredPluginArtifacts } from '../artifacts/plugin-artifact-validation'
import { discoverPlugins, isInvalidDiscoveredPlugin } from '../discovery/plugin-discovery'
import { inspectPluginInstallTree } from '../installation/plugin-install-staging'
import { readPluginPages } from './plugin-pages-file'

const disk = vi.hoisted(() => ({ spelling: new Map<string, string>() }))

// A folder that lists a file under another case than the one that opens it, as on APFS and NTFS.
vi.mock('node:fs/promises', async (importActual) => {
  const actual = await importActual<typeof FsPromises>()
  return {
    ...actual,
    readdir: async (path: string, options?: { withFileTypes: true }) =>
      options
        ? actual.readdir(path, options)
        : (await actual.readdir(path)).map((name) => disk.spelling.get(name) ?? name)
  }
})

let root: string
let dir: string

const manifest = {
  manifestVersion: 2,
  id: 'demo',
  publisher: 'acme',
  name: 'Demo',
  version: '0.1.0',
  engines: { orca: '>=1.4.246' },
  execution: 'sandboxed-ui',
  contributes: { panels: [{ id: 'side', title: 'Side', entry: 'side.html' }] }
}

async function loadedPanels(): Promise<unknown[]> {
  const [plugin] = await discoverPlugins({
    pluginsDir: join(root, 'installed'),
    devPluginPaths: [dir],
    hostVersion: '99.0.0',
    requiredPluginKeys: []
  })
  if (!plugin || isInvalidDiscoveredPlugin(plugin)) {
    throw new Error(`plugin did not load: ${plugin && 'error' in plugin ? plugin.error : ''}`)
  }
  return plugin.manifest.contributes.panels
}

const declare = (file: unknown): Promise<void> =>
  writeFile(join(dir, 'orca-pages.json'), typeof file === 'string' ? file : JSON.stringify(file))

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'orca-plugin-pages-'))
  dir = join(root, 'plugin')
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, 'orca-plugin.json'), JSON.stringify(manifest))
  await writeFile(join(dir, 'side.html'), '<p>side</p>')
  await writeFile(join(dir, 'page.html'), '<p>page</p>')
})

afterEach(async () => {
  disk.spelling.clear()
  await rm(root, { recursive: true, force: true })
})

const SIDE = { id: 'side', title: 'Side', entry: 'side.html' }

it('adds a declared page after the panels, marked as a page', async () => {
  expect(await loadedPanels()).toEqual([SIDE])
  await declare({ pages: [{ id: 'home', title: 'Home', entry: 'page.html', icon: 'bot' }] })
  expect(await loadedPanels()).toEqual([
    SIDE,
    { id: 'home', title: 'Home', entry: 'page.html', icon: 'bot', page: true }
  ])
})

it('leaves out only the pages that break a panel rule, and never the plugin', async () => {
  await declare({
    pages: [
      { id: 'side', title: 'Takes a panel id', entry: 'page.html' },
      { id: 'up', title: 'Up', entry: '../secret.html' },
      { id: 'absent', title: 'Absent', entry: 'absent.html' },
      { id: 'more', title: 'More', entry: 'page.html', capabilities: ['secrets:own'] },
      { id: 'good', title: 'Good', entry: 'page.html' }
    ]
  })
  expect(await loadedPanels()).toEqual([
    SIDE,
    { id: 'good', title: 'Good', entry: 'page.html', page: true }
  ])
  await declare('{ "pages": [')
  expect(await loadedPanels()).toEqual([SIDE])
})

it('loads a page whose id an earlier page without a file also names', async () => {
  await declare({
    pages: [
      { id: 'home', title: 'Absent', entry: 'absent.html' },
      { id: 'home', title: 'Home', entry: 'page.html' }
    ]
  })
  expect(await loadedPanels()).toEqual([
    SIDE,
    { id: 'home', title: 'Home', entry: 'page.html', page: true }
  ])
})

it('reads what a page asks of the workspace list, and leaves out only a page that asks wrongly', async () => {
  await declare({
    pages: [
      { id: 'board', title: 'Board', entry: 'page.html', workspaceList: 'keep' },
      // The same page again, for an Orca that has pages and leaves one out over a setting it lacks.
      { id: 'board', title: 'Board', entry: 'page.html' },
      { id: 'odd', title: 'Odd', entry: 'page.html', workspaceList: 'beside' },
      { id: 'report', title: 'Report', entry: 'page.html', workspaceList: 'hide' }
    ]
  })
  const panels = await loadedPanels()
  expect(panels).toEqual([
    SIDE,
    { id: 'board', title: 'Board', entry: 'page.html', workspaceList: 'keep', page: true },
    { id: 'report', title: 'Report', entry: 'page.html', workspaceList: 'hide', page: true }
  ])
  // A panel is drawn in the sidebar, beside the list already.
  expect(panels.map((panel) => projectPluginPage(Object(panel)))).toEqual([
    {},
    { page: true, keepsWorkspaceList: true },
    { page: true }
  ])
})

it('leaves out a page spelled in another case than its file, and keeps the plugin valid', async () => {
  await writeFile(join(dir, 'other.html'), '<p>other</p>')
  await declare({
    pages: [
      { id: 'home', title: 'Home', entry: 'page.html' },
      { id: 'other', title: 'Other', entry: 'other.html' }
    ]
  })
  disk.spelling.set('page.html', 'Page.html')
  expect(await loadedPanels()).toEqual([
    SIDE,
    { id: 'other', title: 'Other', entry: 'other.html', page: true }
  ])
  const read = await readPluginPages(dir, pluginManifestSchema.parse(manifest))
  expect(read.warnings).toEqual([
    expect.stringContaining('page 1 is left out: page.html: "page.html" is spelled "Page.html"')
  ])
  // `orca plugin validate` checks this manifest, where a page it still held would be an error.
  expect(await validateDeclaredPluginArtifacts(dir, read.manifest)).toEqual({ ok: true })
})

it.skipIf(process.platform === 'win32')(
  'refuses a page a symlink takes outside the plugin',
  async () => {
    await writeFile(join(root, 'secret.html'), 'outside')
    await symlink(join(root, 'secret.html'), join(dir, 'link.html'))
    await declare({ pages: [{ id: 'linked', title: 'Linked', entry: 'link.html' }] })
    expect(await loadedPanels()).toEqual([SIDE])
  }
)

it('gives no page to a plugin whose approval may not cover its code', async () => {
  // Format 1 binds the files to the approval only when the manifest lists a panel, editor or worker.
  await writeFile(
    join(dir, 'orca-plugin.json'),
    JSON.stringify({
      ...manifest,
      manifestVersion: 1,
      execution: undefined,
      pluginApi: 1,
      contributes: {}
    })
  )
  await declare({ pages: [{ id: 'home', title: 'Home', entry: 'page.html' }] })
  expect(await loadedPanels()).toEqual([])
})

it('gives no page to a plugin that may not show a panel', async () => {
  await writeFile(
    join(dir, 'orca-plugin.json'),
    JSON.stringify({ ...manifest, execution: 'data', contributes: {} })
  )
  await declare({ pages: [{ id: 'home', title: 'Home', entry: 'page.html' }] })
  expect(await loadedPanels()).toEqual([])
})

it('asks before an update adds a page or turns a panel into one', async () => {
  const inspect = async () => {
    const tree = await inspectPluginInstallTree({
      rootDir: dir,
      hostVersion: '99.0.0',
      identity: { publisher: 'acme' }
    })
    if (!tree.ok) {
      throw new Error(tree.error)
    }
    return tree.manifest
  }
  const installed = await inspect()
  // Read before the install, else Orca would replace the running version, then stop the new one.
  await declare({ pages: [{ id: 'home', title: 'Home', entry: 'page.html' }] })
  expect(pluginUpdateAccessGrowth(installed, await inspect()).contributions).toEqual(['panels'])
  await writeFile(join(dir, 'orca-plugin.json'), JSON.stringify({ ...manifest, contributes: {} }))
  await declare({ pages: [SIDE] })
  const asPage = await inspect()
  expect(pluginUpdateAccessGrowth(installed, asPage).contributions).toEqual(['panels'])
  expect(pluginUpdateAccessGrowth(asPage, asPage).contributions).toEqual([])
})
