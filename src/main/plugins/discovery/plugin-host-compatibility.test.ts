import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { satisfiesOrcaEngineRange } from '../../../shared/plugins/manifest/plugin-manifest-engine-range'
import {
  ORCA_PLUGIN_COMPATIBILITY_VERSION,
  pluginHostVersion
} from '../../../shared/plugins/installation/plugin-host-version'
import {
  discoverPlugins,
  isInvalidDiscoveredPlugin,
  type ValidDiscoveredPlugin
} from './plugin-discovery'

const roots: string[] = []

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

function manifest(id: string, orca: string): unknown {
  return {
    manifestVersion: 2,
    id,
    name: id,
    version: '1.0.0',
    engines: { orca },
    execution: 'data'
  }
}

it('pins the inherited Kairo plugin compatibility baseline to implemented capabilities', () => {
  expect(ORCA_PLUGIN_COMPATIBILITY_VERSION).toBe('1.4.276')
  expect(pluginHostVersion()).toBe('1.4.276')
  expect(satisfiesOrcaEngineRange(pluginHostVersion(), '>=1.4.276')).toBe(true)
  expect(satisfiesOrcaEngineRange(pluginHostVersion(), '>=1.4.277')).toBe(false)
})

it('loads compatible local plugins and rejects newer engines.orca requirements', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-plugin-compat-'))
  roots.push(root)
  const compatible = join(root, 'compatible')
  const incompatible = join(root, 'incompatible')
  await mkdir(compatible)
  await mkdir(incompatible)
  await writeFile(
    join(compatible, 'orca-plugin.json'),
    JSON.stringify(manifest('compatible', '>=1.4.276'))
  )
  await writeFile(
    join(incompatible, 'orca-plugin.json'),
    JSON.stringify(manifest('incompatible', '>=1.4.277'))
  )

  const discovered = await discoverPlugins({
    pluginsDir: join(root, 'installed'),
    devPluginPaths: [compatible, incompatible],
    hostVersion: pluginHostVersion(),
    requiredPluginKeys: []
  })

  const valid = discovered.filter(
    (plugin): plugin is ValidDiscoveredPlugin => !isInvalidDiscoveredPlugin(plugin)
  )
  const invalid = discovered.filter(isInvalidDiscoveredPlugin)
  expect(valid.map((plugin) => plugin.manifest.id)).toEqual(['compatible'])
  expect(invalid).toHaveLength(1)
  expect(invalid[0]?.error).toBe('requires Kairo >=1.4.277 (this is 1.4.276)')
})
