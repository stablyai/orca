import { afterEach, expect, it, vi } from 'vitest'
import { replaceRuntimeEnvironmentRevisions } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { publicRuntimeEnvironment } from '@/runtime/rpc/testing/paired-runtime-environment-test-fixture'
import { createTestStore, seedStore } from '../../../testing/app-store-test-fixture'
import { clientHostCookieImportTarget } from './browser-page-cookie-import-route'

const browsers = [{ family: 'chrome', label: 'Chrome', profiles: [], selectedProfile: 'Default' }]
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: async (_target: unknown, method: string) =>
    method === 'browser.profileDetectBrowsers' ? { browsers } : { ok: false, reason: 'remote' }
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
  const { fetchDetectedBrowsers, importCookiesFromBrowser } = store.getState()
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
