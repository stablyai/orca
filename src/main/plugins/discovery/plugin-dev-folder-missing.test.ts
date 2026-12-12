import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import type { PluginService } from '../plugin-service'
import { discoverPlugins, type DiscoveredPlugin } from './plugin-discovery'
import { buildPluginList } from './plugin-list-projection'

let root: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'orca-dev-folder-missing-'))
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

it('tells a deleted dev folder apart from one without a manifest', async () => {
  // Why the name: a read error's message carries this path, and a size error says `exceeds`.
  const deleted = join(root, 'exceeds-deleted')
  const empty = join(root, 'empty')
  await mkdir(empty)

  const discovered = await discoverPlugins({
    pluginsDir: join(root, 'installed'),
    devPluginPaths: [deleted, empty],
    hostVersion: '99.0.0',
    requiredPluginKeys: []
  })

  expect(discovered.map((plugin) => 'error' in plugin && plugin.error)).toEqual([
    'development folder not found',
    'missing orca-plugin.json'
  ])
})

it('keys an invalid dev folder the same wherever it sits in the list', async () => {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: invalid entries read only these two options
  const service = {
    options: { getPluginConsents: () => ({}), getDisabledPlugins: () => [] }
  } as unknown as PluginService
  const invalidDev = (rootDir: string): DiscoveredPlugin => ({
    rootDir,
    error: 'development folder not found',
    isDev: true
  })
  const keysOf = async (discovered: DiscoveredPlugin[]) =>
    (await buildPluginList(service, { version: 1, plugins: {} }, discovered)).map(
      (entry) => entry.pluginKey
    )

  expect(await keysOf([invalidDev('/home/me/notes-plugin')])).toEqual([
    'invalid-development-plugin-9769834fd280'
  ])
  expect(
    await keysOf([invalidDev('/home/me/other'), invalidDev('/home/me/notes-plugin')])
  ).toContain('invalid-development-plugin-9769834fd280')
})
