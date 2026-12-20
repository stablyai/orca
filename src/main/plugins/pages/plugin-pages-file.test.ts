import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { pluginUpdateAccessGrowth } from '../../../shared/plugins/approval/plugin-update-access-growth'
import { discoverPlugins, isInvalidDiscoveredPlugin } from '../discovery/plugin-discovery'
import { inspectPluginInstallTree } from '../installation/plugin-install-staging'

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

it('shows an update its new page before anything is installed', async () => {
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
  await declare({ pages: [{ id: 'home', title: 'Home', entry: 'page.html' }] })
  // Else Orca would replace the running version, then stop the new one to ask.
  expect(pluginUpdateAccessGrowth(installed, await inspect()).contributions).toEqual(['panels'])
})
