import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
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

function createUpdater(
  userDataPath: string,
  listed: string,
  refreshKillList: () => Promise<void> = async () => undefined
) {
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
  const plugins = [plugin]
  const changes: Record<string, string>[] = []
  const installs: (() => boolean)[] = []
  const installRelease = async (_preview: unknown, options: { stillAllowed: () => boolean }) => {
    installs.push(options.stillAllowed)
    return {
      ok: true as const,
      pluginKey: KEY,
      version: release.version,
      contentHash: release.contentHash,
      consentFingerprint: plugin.consentFingerprint,
      resolvedCommit: release.commit
    }
  }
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
  const options: ConstructorParameters<typeof PluginAutoUpdater>[0] = {
    pluginService: {
      options: {
        userDataPath,
        isPluginSystemEnabled: () => true,
        getPluginConsents: () =>
          Object.fromEntries(plugins.map((item) => [item.pluginKey, item.consentFingerprint])),
        getDisabledPlugins: () => [],
        getPluginKillListEntry: () => null
      },
      getDiscovered: () => plugins,
      findValidPlugin: (key) => plugins.find((item) => item.pluginKey === key) ?? null,
      refresh: async () => undefined
    },
    installer,
    firstSeen: { firstSeen: async () => 0 },
    isEnabled: () => true,
    refreshCatalogs: async () => undefined,
    refreshKillList,
    approve: async () => undefined,
    onChanged: (_state, updated) => changes.push(updated)
  }
  return { updater: new PluginAutoUpdater(options), options, installs, installer, plugins, changes }
}

async function runPass(userDataPath: string, listed: string) {
  const { updater } = createUpdater(userDataPath, listed)
  await updater.run()
  return updater.getState().updated[KEY]
}

describe('PluginAutoUpdater', () => {
  it.each(['disabled', 'replaced'])(
    'skips a predecessor %s during the safety check',
    async (change) => {
      const { updater, options, plugins } = createUpdater(await tempRoot(), '1.1.0')
      options.refreshKillList = async () => {
        if (change === 'disabled') {
          options.pluginService.options.getDisabledPlugins = () => [KEY]
        } else {
          plugins[0] = { ...plugins[0], manifest: manifestOf('1.2.0'), contentHash: 'd'.repeat(64) }
        }
      }
      await updater.run()
      expect(updater.getState()).toEqual({ updated: {}, needsReview: {} })
    }
  )

  it('reports a published worker awaiting approval when auto-update stops during discovery', async () => {
    const { updater, options, installer, plugins, changes } = createUpdater(
      await tempRoot(),
      '1.1.0'
    )
    const worker = (version: string, contentHash: string) => {
      const manifest = { ...manifestOf(version), main: 'worker.js' }
      return {
        ...plugins[0],
        manifest,
        contentHash,
        consentFingerprint: fingerprintPluginConsent(manifest, contentHash)
      }
    }
    const previous = worker('1.0.0', 'a'.repeat(64))
    const next = worker('1.1.0', 'b'.repeat(64))
    plugins[0] = previous
    let approval = previous.consentFingerprint
    options.pluginService.options.getPluginConsents = () => ({ [KEY]: approval })
    options.approve = async (_key, fingerprint) => {
      approval = fingerprint
    }
    const preview = installer.previewInstalledUpdate
    installer.previewInstalledUpdate = async (key) => ({
      ...(await preview(key)),
      manifest: next.manifest,
      repositoryMoved: true
    })
    await updater.run()
    expect(updater.getHeldForReview()[KEY]?.reason).toBe('repository')
    installer.previewInstalledUpdate = async (key) => ({
      ...(await preview(key)),
      manifest: next.manifest
    })
    installer.install = async () => ({
      ok: true,
      pluginKey: KEY,
      version: '1.1.0',
      contentHash: next.contentHash,
      consentFingerprint: next.consentFingerprint,
      resolvedCommit: 'c'.repeat(40)
    })
    options.pluginService.refresh = async () => {
      plugins[0] = next
      updater.syncPeriodicRun(false)
    }
    changes.length = 0
    await updater.run()
    expect(approval).toBe(previous.consentFingerprint)
    expect(changes).toEqual([{}])
    expect(updater.getHeldForReview()).toEqual({})
    expect(updater.getState()).toEqual({ updated: {}, needsReview: { 'samples.demo': '1.1.0' } })
  })

  it('drains a revoked safety-list pass and admits only the newly enabled pass', async () => {
    const checking = Promise.withResolvers<void>()
    const resume = Promise.withResolvers<void>()
    const { updater, installs } = createUpdater(await tempRoot(), '1.1.0', async () => {
      checking.resolve()
      await resume.promise
    })
    const stale = updater.run()
    await checking.promise
    updater.syncPeriodicRun(false)
    updater.syncPeriodicRun(true)
    try {
      const current = updater.run()
      resume.resolve()
      await Promise.all([stale, current])
      expect(updater.getState().updated[KEY]).toBe('1.1.0')
      expect(installs.map((allowed) => allowed())).toEqual([true])
      updater.syncPeriodicRun(false)
      updater.syncPeriodicRun(true)
      expect(installs.map((allowed) => allowed())).toEqual([false])
    } finally {
      updater.dispose()
    }
  })

  it('keeps completed updates once and discards partial review decisions on cancellation', async () => {
    const { updater, plugins, installer, changes } = createUpdater(await tempRoot(), '1.1.0')
    plugins.push(
      { ...plugins[0], pluginKey: 'samples.moved' },
      { ...plugins[0], pluginKey: 'samples.pending' }
    )
    const preview = installer.previewInstalledUpdate
    installer.previewInstalledUpdate = async (key) => {
      const result = await preview(key)
      if (key === 'samples.pending') {
        updater.syncPeriodicRun(false)
      }
      return key === 'samples.moved' ? { ...result, repositoryMoved: true } : result
    }
    await updater.run()
    expect(changes).toEqual([{ 'samples.demo': '1.1.0' }])
    expect(updater.getState()).toEqual({ updated: { 'samples.demo': '1.1.0' }, needsReview: {} })
    expect(updater.getHeldForReview()).toEqual({})
  })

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
    expect(await runPass(userDataPath, '1.1.0')).toBeUndefined()
    expect(await runPass(userDataPath, '1.2.0')).toBe('1.2.0')
    // Why: a manual Update to the same release ends the hold.
    expect((await install(pluginsDir, '1.1.0')).ok).toBe(true)
    expect(await runPass(userDataPath, '1.1.0')).toBe('1.1.0')
  })
})
