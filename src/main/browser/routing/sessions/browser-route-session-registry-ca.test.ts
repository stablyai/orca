// A CA change that lands while a route partition is still being prepared must reach that
// partition too; otherwise the in-flight apply installs trust for the CA that was just removed.
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import type * as ProxyCaBundleModule from '../../../network/proxy-ca-bundle'
import type { ProxyCaLoadResult } from '../../../network/proxy-ca-bundle'
import { BrowserRouteSessionRegistry } from './browser-route-session-registry'
import type { BrowserRouteElectronSession } from './browser-route-session-policy'

type BundleLoadControl = {
  started: (() => void) | null
  finish: ((result: ProxyCaLoadResult) => void) | null
}

const bundleLoad = vi.hoisted((): BundleLoadControl => ({ started: null, finish: null }))

vi.mock('../../../network/proxy-ca-bundle', async (importOriginal) => ({
  ...(await importOriginal<typeof ProxyCaBundleModule>()),
  loadProxyCaBundle: () =>
    new Promise<ProxyCaLoadResult>((resolve) => {
      bundleLoad.finish = resolve
      bundleLoad.started?.()
    })
}))

it('clears CA trust on a partition whose preparation was loading the removed CA', async () => {
  const setCertificateVerifyProc = vi.fn()
  const session: BrowserRouteElectronSession = {
    setProxy: async () => {},
    closeAllConnections: async () => {},
    resolveProxy: async () => 'SOCKS5 127.0.0.1:4100',
    setCertificateVerifyProc
  }
  const bindings = new Map<string, string>()
  let settings = { httpProxyCaPath: join(tmpdir(), 'route-ca.pem') }
  const registry = new BrowserRouteSessionRegistry({
    validateProfile: () => {},
    getSession: () => session,
    setupPolicies: () => {},
    clearPolicies: () => {},
    readProxySettings: () => settings,
    retirePageAuthority: () => true,
    bindingStore: {
      get: (partition) => bindings.get(partition) ?? null,
      listBindings: () => new Map(),
      set: (partition, fingerprint) => (bindings.set(partition, fingerprint), []),
      touch: () => {},
      findPartitionByFingerprint: () => null,
      rebind: (partition, fingerprint) => void bindings.set(partition, fingerprint)
    }
  })
  const loading = new Promise<void>((resolve) => (bundleLoad.started = resolve))
  const prepared = registry.preparePage({
    identity: {
      orcaProfileId: 'profile',
      browserProfileId: 'default',
      authorityConnectionIdentity: 'authority',
      executionHostIdentity: 'host'
    },
    storageScope: 'scope',
    browserPageId: 'page-1',
    pageHostGeneration: 1,
    rendererWebContentsId: 7,
    proxyEndpoint: { host: '127.0.0.1', port: 4100 }
  })
  await loading

  // What settings:set does: store the cleared CA, then reapply it to route sessions.
  settings = { httpProxyCaPath: '' }
  await registry.reapplyProxyCaTrust(settings)
  bundleLoad.finish!({
    bundle: { path: 'ca', cacheKey: 'ca-a', pemBlocks: [], anchors: [] },
    error: null
  })
  await prepared

  expect(setCertificateVerifyProc).toHaveBeenLastCalledWith(null)
})
