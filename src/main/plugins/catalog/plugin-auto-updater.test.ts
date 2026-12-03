import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { fingerprintPluginConsent } from '../../../shared/plugins/approval/plugin-consent-fingerprint'
import { pluginManifestSchema } from '../../../shared/plugins/manifest/plugin-manifest'
import { getUserPluginsDir, type ValidDiscoveredPlugin } from '../discovery/plugin-discovery'
import { installPluginFromLocalPath, rollbackInstalledPlugin } from '../installation/plugin-install'
import { PluginAutoUpdater } from './plugin-auto-updater'

const KEY = 'samples.demo'
const roots: string[] = []

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

async function tempRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'orca-plugin-auto-update-'))
  roots.push(root)
  return root
}

function manifestOf(version: string): ValidDiscoveredPlugin['manifest'] {
  return pluginManifestSchema.parse({
    manifestVersion: 1,
    id: 'demo',
    publisher: 'samples',
    name: 'Demo',
    version,
    engines: { orca: '>=1.0.0' },
    pluginApi: 1,
    capabilities: []
  })
}

async function install(pluginsDir: string, version: string) {
  const sourcePath = await tempRoot()
  await writeFile(join(sourcePath, 'orca-plugin.json'), JSON.stringify(manifestOf(version)))
  return installPluginFromLocalPath({ pluginsDir, sourcePath, hostVersion: '1.4.0' })
}

/** One pass over an approved 1.0.0 install whose catalog lists `listed`; resolves to the install mock. */
async function runPass(userDataPath: string, listed: string): Promise<ReturnType<typeof vi.fn>> {
  const manifest = manifestOf('1.0.0')
  const contentHash = 'a'.repeat(64)
  const plugin: ValidDiscoveredPlugin = {
    pluginKey: KEY,
    rootDir: join(getUserPluginsDir(userDataPath), KEY, contentHash),
    manifest,
    consentFingerprint: fingerprintPluginConsent(manifest, contentHash),
    contentHash,
    isDev: false
  }
  const release = { version: listed, commit: 'c'.repeat(40), contentHash: 'b'.repeat(64) }
  const installRelease = vi.fn(async () => ({
    ok: true as const,
    pluginKey: KEY,
    version: release.version,
    contentHash: release.contentHash,
    consentFingerprint: plugin.consentFingerprint,
    resolvedCommit: release.commit
  }))
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the updater reads only these fields of a listing and a preview
  const installer = {
    readInstallLockfile: async () => ({ version: 1, plugins: {} }),
    findInstalledUpdateListing: async () => ({
      listing: { marketplaceSourceId: 'source', release },
      officialCatalog: true
    }),
    previewInstalledUpdate: async () => ({
      marketplaceSourceId: 'source',
      resolvedCommit: release.commit,
      contentHash: release.contentHash,
      manifest: manifestOf(release.version)
    }),
    install: installRelease
  } as unknown as ConstructorParameters<typeof PluginAutoUpdater>[0]['installer']
  const updater = new PluginAutoUpdater({
    pluginService: {
      options: {
        userDataPath,
        isPluginSystemEnabled: () => true,
        getPluginConsents: () => ({ [KEY]: plugin.consentFingerprint }),
        getDisabledPlugins: () => [],
        getPluginKillListEntry: () => null
      },
      getDiscovered: () => [plugin],
      findValidPlugin: () => plugin,
      refresh: async () => undefined
    },
    installer,
    firstSeen: { firstSeen: async () => 0 },
    isEnabled: () => true,
    refreshCatalogs: async () => undefined,
    refreshKillList: async () => undefined,
    approve: async () => undefined,
    onChanged: () => undefined
  })
  await updater.run()
  return installRelease
}

describe('PluginAutoUpdater', () => {
  it('skips only the release the user rolled back from', async () => {
    const userDataPath = await tempRoot()
    const pluginsDir = getUserPluginsDir(userDataPath)
    expect((await install(pluginsDir, '1.0.0')).ok).toBe(true)
    expect((await install(pluginsDir, '1.1.0')).ok).toBe(true)
    const rollback = await rollbackInstalledPlugin({
      pluginsDir,
      pluginKey: KEY,
      hostVersion: '1.4.0'
    })
    expect(rollback.ok).toBe(true)
    expect(await runPass(userDataPath, '1.1.0')).not.toHaveBeenCalled()
    expect(await runPass(userDataPath, '1.2.0')).toHaveBeenCalledTimes(1)
    // Why: a manual Update to the same release ends the hold.
    expect((await install(pluginsDir, '1.1.0')).ok).toBe(true)
    expect(await runPass(userDataPath, '1.1.0')).toHaveBeenCalledTimes(1)
  })
})
