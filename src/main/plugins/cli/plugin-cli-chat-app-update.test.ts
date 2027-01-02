import { afterEach, expect, it, vi } from 'vitest'
import type { PluginCliInstallCandidate } from './plugin-cli-install-candidates'
import type { PluginCliInstallDeps } from './plugin-cli-install'
import { PLUGIN_CHAT_APPS_SINCE } from '#shared/plugins/manifest/plugin-schema-field-docs'

const KEY = 'samples.chat'
const PLACE = { kind: 'folder' as const, path: '/chat' }

afterEach(() => vi.unstubAllGlobals())

// `--all` runs without anybody looking, and new code could read and write in the owner's name.
it.each([
  ['is turned off', { disabled: true, main: 'worker.js' }],
  ['only brings a theme now', { disabled: false, main: undefined }]
])('asks before it replaces a chat app plugin that %s', async (_name, { disabled, main }) => {
  vi.resetModules()
  vi.stubGlobal('ORCA_CHAT_APP_PLUGINS', 'main')
  const { settlePluginCliCandidate } = await import('./plugin-cli-install')
  const { testPluginManifest } = await import('../plugin-service.test-fixture')
  const base = { id: 'chat', engines: { orca: `>=${PLUGIN_CHAT_APPS_SINCE}` } }
  const chatApps = [{ id: 'chat', name: 'Chat', chatApi: 'trial-2' }]
  const installed = {
    pluginKey: KEY,
    rootDir: '/plugins/chat',
    isDev: false,
    contentHash: 'old',
    consentFingerprint: 'old',
    manifest: testPluginManifest({ ...base, main: 'worker.js', contributes: { chatApps } })
  }
  const install = vi.fn()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: deciding about approval reads only these members.
  const deps = {
    service: {
      options: {
        isPluginSystemEnabled: () => true,
        getDisabledPlugins: () => (disabled ? [KEY] : []),
        getPluginConsents: () => ({ [KEY]: 'old' })
      },
      findValidPlugin: () => installed
    },
    catalogs: {
      installer: {
        readInstallLockfile: async () => ({
          plugins: { [KEY]: { version: '1.0.0', source: { kind: 'local-path', path: PLACE.path } } }
        })
      }
    }
  } as unknown as PluginCliInstallDeps
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: as above.
  const candidate = {
    pluginKey: KEY,
    location: PLACE,
    contentHash: 'new',
    consentFingerprint: 'new',
    manifest: testPluginManifest({ ...base, version: '1.1.0', main }),
    install
  } as unknown as PluginCliInstallCandidate
  await expect(settlePluginCliCandidate(deps, candidate, 'update', undefined)).rejects.toThrow(
    'connects a chat app'
  )
  expect(install).not.toHaveBeenCalled()
})
