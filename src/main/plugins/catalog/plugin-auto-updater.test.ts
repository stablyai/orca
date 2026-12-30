import { afterEach, expect, it, vi } from 'vitest'
import { PLUGIN_CHAT_APPS_SINCE } from '#shared/plugins/manifest/plugin-schema-field-docs'

const KEY = 'samples.chat'

afterEach(() => vi.unstubAllGlobals())

/** One automatic pass over an approved plugin whose official catalog lists 1.1.0. */
async function pass(contributes: object, { wentBack = false, unchecked = false } = {}) {
  vi.resetModules()
  vi.stubGlobal('ORCA_CHAT_APP_PLUGINS', 'main')
  const { PluginAutoUpdater } = await import('./plugin-auto-updater')
  const { testPluginManifest } = await import('../plugin-service.test-fixture')
  const plugin = (version: string) => ({
    pluginKey: KEY,
    rootDir: `/plugins/${KEY}/${version}`,
    manifest: testPluginManifest({
      id: 'chat',
      main: 'worker.js',
      engines: { orca: `>=${PLUGIN_CHAT_APPS_SINCE}` },
      version,
      contributes
    }),
    contentHash: `hash-${version}`,
    consentFingerprint: `consent-${version}`,
    isDev: false
  })
  const next = plugin('1.1.0')
  let current = plugin('1.0.0')
  const release = { version: '1.1.0', commit: 'commit', contentHash: next.contentHash }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the pass reads only these members.
  const installer = {
    readInstallLockfile: async () => ({ version: 1, plugins: {} }),
    findInstalledUpdateListing: async () => ({
      listing: { marketplaceSourceId: 'official', release },
      officialCatalog: true
    }),
    previewInstalledUpdate: async () => ({
      ...next,
      marketplaceSourceId: 'official',
      resolvedCommit: release.commit,
      ...(unchecked ? { blockedByKillList: { unchecked: true, reason: 'not checked' } } : {})
    }),
    install: async (_preview: unknown, options: { expectedInstalledContentHash?: string }) => {
      if (options.expectedInstalledContentHash !== current.contentHash) {
        return { ok: false, error: 'plugin changed' }
      }
      current = next
      return { ...next, ok: true, version: '1.1.0', resolvedCommit: release.commit }
    }
  } as unknown as ConstructorParameters<typeof PluginAutoUpdater>[0]['installer']
  const updater = new PluginAutoUpdater({
    pluginService: {
      options: {
        userDataPath: '/nowhere',
        isPluginSystemEnabled: () => true,
        getDisabledPlugins: () => [],
        getPluginConsents: () => ({ [KEY]: 'consent-1.0.0' })
      },
      getDiscovered: () => [current],
      findValidPlugin: () => current,
      isBeingRemoved: () => false,
      refresh: async () => undefined,
      replaceVersion: (_key, replace) => replace()
    },
    installer,
    firstSeen: { firstSeen: async () => 0 },
    isEnabled: () => true,
    refreshCatalogs: async () => undefined,
    refreshKillList: async () => {
      if (wentBack) {
        current = plugin('0.9.0')
      }
    },
    approve: async () => undefined,
    onChanged: () => undefined
  })
  await updater.run()
  return { version: current.manifest.version, held: updater.getHeldForReview() }
}

// New code that runs unasked could write and approve in the owner's name.
it('never installs an update of a chat app plugin on its own, also when it wants nothing new', async () => {
  const chatApps = [{ id: 'chat', name: 'Chat', chatApi: 'trial-2' }]
  expect(await pass({ chatApps })).toEqual({
    version: '1.0.0',
    held: { [KEY]: { version: '1.1.0', reason: 'chat-app' } }
  })
  // Orca would not run it, so nobody is asked about it.
  expect(await pass({ chatApps }, { unchecked: true })).toEqual({ version: '1.0.0', held: {} })
  expect(await pass({})).toEqual({ version: '1.1.0', held: {} })
  // What was compared is not what it would replace any more.
  expect(await pass({}, { wentBack: true })).toEqual({ version: '0.9.0', held: {} })
})
