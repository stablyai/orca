import { expect, it } from 'vitest'
import type { DiscoveredPlugin } from '../discovery/plugin-discovery'
import { buildPluginList } from '../discovery/plugin-list-projection'
import type { PluginService } from '../plugin-service'
import { unloadPluginDevFolder, type PluginDevFolderService } from './plugin-dev-folders'

it('unloads the dev folder behind the key the list shows, and only that one', async () => {
  const discovered: DiscoveredPlugin[] = [
    { pluginKey: 'acme.installed', rootDir: '/plugins/acme.installed', error: 'bad', isDev: false },
    { rootDir: '/dev/first', error: 'development folder not found', isDev: true },
    { rootDir: '/dev/second', error: 'development folder not found', isDev: true }
  ]
  let stored = ['/dev/first', '/dev/second']
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: invalid entries read only these options
  const listService = {
    options: { getPluginConsents: () => ({}), getDisabledPlugins: () => [] }
  } as unknown as PluginService
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: unload reads only these members
  const devService = {
    options: { getDevPluginPaths: () => stored },
    getDiscovered: () => discovered,
    refresh: async () => undefined
  } as unknown as PluginDevFolderService

  const listed = await buildPluginList(listService, { version: 1, plugins: {} }, discovered)
  const secondKey = listed[2]!.pluginKey

  await unloadPluginDevFolder({
    service: devService,
    writes: {
      setDevPluginPaths: (paths) => {
        stored = paths
      }
    },
    target: { pluginKey: secondKey }
  })

  expect(stored).toEqual(['/dev/first'])
})
