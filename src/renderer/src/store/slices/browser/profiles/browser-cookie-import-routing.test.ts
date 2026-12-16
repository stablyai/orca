import { afterEach, expect, it, vi } from 'vitest'
import { replaceRuntimeEnvironmentRevisions } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { publicRuntimeEnvironment } from '@/runtime/rpc/testing/paired-runtime-environment-test-fixture'
import { toRuntimeExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { toRelayedWslHostEnvironmentId } from '../../../../../../shared/remote-runtime/relay/relayed-wsl-host-id'
import { createTestStore, seedStore } from '../../../testing/app-store-test-fixture'
import { clientHostCookieImportTarget } from './browser-page-cookie-import-route'

const browsers = [{ family: 'chrome', label: 'Chrome', profiles: [], selectedProfile: 'Default' }]
const distro = toRelayedWslHostEnvironmentId({
  pairedEnvironmentId: 'server',
  hostEnvironmentId: 'wsl:ubuntu'
})
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: async (target: { environmentId: string }, method: string) => {
    if (target.environmentId === distro) {
      return method === 'browser.profileList'
        ? { executorRuntimeId: 'ubuntu', profiles: [{ id: 'work' }] }
        : { cleared: true }
    }
    return method === 'browser.profileDetectBrowsers'
      ? { browsers }
      : { ok: false, reason: 'remote' }
  }
}))

afterEach(() => {
  replaceRuntimeEnvironmentRevisions([])
  vi.unstubAllGlobals()
})

it('keeps identical Chrome profiles separate across hosting changes and rejects a re-paired retry', async () => {
  let hosting = false
  vi.stubGlobal('window', {
    api: {
      browser: {
        sessionDetectBrowsersForClientHost: async () => (hosting ? browsers : null),
        sessionImportFromBrowserForClientHost: async () =>
          hosting ? { ok: false, reason: 'desktop' } : null
      }
    }
  })
  const store = createTestStore()
  const pair = (pairingRevision: number) => {
    const runtimeEnvironments = [publicRuntimeEnvironment({ id: 'server', pairingRevision })]
    replaceRuntimeEnvironmentRevisions(runtimeEnvironments)
    seedStore(store, { browserSessionHostIdOverride: 'runtime:server', runtimeEnvironments })
  }
  pair(11)
  const { fetchDetectedBrowsers, importCookiesFromBrowser, importCookiesToProfile } =
    store.getState()
  const server = await fetchDetectedBrowsers()
  const run = (detection: typeof server) =>
    importCookiesFromBrowser(
      'default',
      'chrome',
      'Default',
      undefined,
      undefined,
      detection.detectedBrowsersHost
    )
  hosting = true
  const desktop = await fetchDetectedBrowsers()
  expect(await run(server)).toMatchObject({ reason: 'remote', executionMachine: 'remote' })
  expect(await run(desktop)).toMatchObject({ reason: 'desktop', executionMachine: 'client' })
  hosting = false
  expect(await run(desktop)).toMatchObject({ reasonCode: 'connectionEnded' })
  pair(22)
  await fetchDetectedBrowsers()
  expect(await run(server)).toMatchObject({ reasonCode: 'serverRepaired' })
  expect(await run(desktop)).toMatchObject({ reasonCode: 'serverRepaired' })
  const file = { profileId: 'default', hostId: 'runtime:server', pairingRevision: 11 } as const
  expect(await importCookiesToProfile(file)).toMatchObject({ reasonCode: 'serverRepaired' })
  expect(
    await importCookiesToProfile({
      ...file,
      pageRoute: {
        kind: 'client-host',
        environmentId: 'server',
        browserPageId: 'page',
        hostLabel: 'Server'
      }
    })
  ).toMatchObject({ reasonCode: 'serverRepaired' })
  seedStore(store, { browserSessionHostIdOverride: 'local' })
  expect(await importCookiesToProfile(file)).toMatchObject({ reasonCode: 'connectionEnded' })
})

it('sends an unlisted page for live lease verification but rejects an unlisted Settings target', () => {
  const state = { runtimeEnvironments: [], browserSessionProfilesByHostId: {} }
  const view = 'teammate-view:person:home:bot:account'
  const page = {
    kind: 'client-host' as const,
    environmentId: view,
    browserPageId: 'page',
    hostLabel: 'Host'
  }
  expect(clientHostCookieImportTarget(state, view, 'default', page)).toEqual({
    environmentId: view,
    browserPageId: 'page',
    profileId: 'default',
    pairingRevision: null
  })
  expect(() => clientHostCookieImportTarget(state, view, 'default', null)).toThrow()
  expect(() => clientHostCookieImportTarget(state, 'other', 'default', page)).toThrow()
})

it('never counts a distro clear as signing out its Windows host and rejects a replaced pairing', async () => {
  vi.stubGlobal('window', {
    api: { browser: { sessionClearCookiesForClientHost: async () => 'not-applicable' } }
  })
  const { clearBrowserProfileCookies } = createTestStore().getState()
  const pair = (pairingRevision: number) =>
    replaceRuntimeEnvironmentRevisions([
      publicRuntimeEnvironment({ id: 'server', pairingRevision })
    ])
  pair(11)
  const target = {
    hostId: toRuntimeExecutionHostId(distro),
    pairingRevision: 11,
    profileId: 'default'
  }
  expect(await clearBrowserProfileCookies(target)).toBe('server-only')
  expect(
    await clearBrowserProfileCookies({ ...target, profileId: 'work', serverClearsAnyProfile: true })
  ).toBe('server-only')
  pair(22)
  expect(await clearBrowserProfileCookies(target)).toBe(false)
})
