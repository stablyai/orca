import { rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  createProxyCaTempDir,
  createProxyCaTestPki
} from '../../../network/__fixtures__/proxy-ca-fixtures'
import type { ProxyCaVerifyRequest } from '../../../network/proxy-ca-trust'
import {
  clearBrowserRouteSessionProxyCaTrust,
  prepareBrowserRouteSessionPolicy,
  reapplyBrowserRouteSessionProxyCaTrust,
  type BrowserRouteElectronSession,
  type BrowserRouteViewer
} from './browser-route-session-policy'

const SOCKS = 'SOCKS5 127.0.0.1:4100'

// Chromium's answers for the two probes under each rule string, as Electron 41 resolves them
// (loopback is proxied unless bypassed; `*` sends the rest direct).
function session(): BrowserRouteElectronSession & {
  rules: string[]
  closeAllConnections: ReturnType<typeof vi.fn>
  getVerifyProc: () =>
    | ((request: ProxyCaVerifyRequest, callback: (result: number) => void) => void)
    | null
} {
  const rules: string[] = []
  let verifyProc:
    | ((request: ProxyCaVerifyRequest, callback: (result: number) => void) => void)
    | null = null
  return {
    rules,
    getVerifyProc: () => verifyProc,
    setProxy: async (config) => void rules.push(config.proxyBypassRules),
    closeAllConnections: vi.fn(async () => {}),
    resolveProxy: async (url) =>
      new URL(url).hostname === '127.0.0.1' || !rules.at(-1)?.startsWith('*') ? SOCKS : 'DIRECT',
    setCertificateVerifyProc: (proc) => {
      verifyProc = proc
    }
  }
}

async function prepare(viewer: BrowserRouteViewer | undefined) {
  const routed = session()
  await prepareBrowserRouteSessionPolicy({
    partition: 'persist:p',
    browserProfileId: 'default',
    proxyEndpoint: { host: '127.0.0.1', port: 4100 },
    ...(viewer ? { viewer } : {}),
    dependencies: {
      getSession: () => routed,
      setupPolicies: () => {},
      clearPolicies: () => {}
    }
  })
  return routed.rules
}

describe('what a client-hosted page sends through its host', () => {
  it('sends everything through one of your own computers, as before', async () => {
    expect(await prepare(undefined)).toEqual(['<-loopback>'])
    expect(await prepare('own-computer')).toEqual(['<-loopback>'])
  })

  it('sends only loopback through a teammate’s host, the rest direct from this machine', async () => {
    expect(await prepare('teammate')).toEqual(['*,<-loopback>,169.254.0.0/16,fe80::/10'])
  })
})

describe('remote browser route session proxy CA scoping', () => {
  const pki = createProxyCaTestPki()
  const tempDirs: string[] = []

  afterEach(() => {
    while (tempDirs.length > 0) {
      rmSync(tempDirs.pop()!, { recursive: true, force: true })
    }
  })

  function makeCaFile(pem: string): string {
    const dir = createProxyCaTempDir('orca-route-ca-')
    tempDirs.push(dir)
    const caPath = join(dir, 'ca.pem')
    writeFileSync(caPath, pem)
    return caPath
  }

  it('trusts the configured proxy CA on proxied remote-route hosts, rejects DIRECT teammate hosts, and closes sockets on CA removal', async () => {
    const caPath = makeCaFile(pki.proxyCa.cert)

    const ownSession = session()
    await prepareBrowserRouteSessionPolicy({
      partition: 'persist:p-own',
      browserProfileId: 'default',
      proxyEndpoint: { host: '127.0.0.1', port: 4100 },
      viewer: 'own-computer',
      dependencies: {
        getSession: () => ownSession,
        setupPolicies: () => {},
        clearPolicies: () => {},
        readProxySettings: () => ({ httpProxyCaPath: caPath })
      }
    })
    const ownProc = ownSession.getVerifyProc()
    expect(ownProc).toBeTypeOf('function')

    const ownResult = await new Promise<number>((resolve) =>
      ownProc!(
        {
          hostname: 'api.example.com',
          certificate: { data: pki.leaf.cert },
          verificationResult: 'net::ERR_CERT_AUTHORITY_INVALID'
        },
        resolve
      )
    )
    expect(ownResult).toBe(0)

    // Teammate partitions route external hosts DIRECT; the proxy CA must NOT apply there.
    const teammateSession = session()
    await prepareBrowserRouteSessionPolicy({
      partition: 'persist:p-teammate',
      browserProfileId: 'default',
      proxyEndpoint: { host: '127.0.0.1', port: 4100 },
      viewer: 'teammate',
      dependencies: {
        getSession: () => teammateSession,
        setupPolicies: () => {},
        clearPolicies: () => {},
        readProxySettings: () => ({ httpProxyCaPath: caPath })
      }
    })
    const teammateProc = teammateSession.getVerifyProc()
    expect(teammateProc).toBeTypeOf('function')
    const teammateExternalResult = await new Promise<number>((resolve) =>
      teammateProc!(
        {
          hostname: 'api.example.com',
          certificate: { data: pki.leaf.cert },
          verificationResult: 'net::ERR_CERT_AUTHORITY_INVALID'
        },
        resolve
      )
    )
    expect(teammateExternalResult).toBe(-3)

    // Clearing the CA removes the verify proc and closes pooled connections.
    ownSession.closeAllConnections.mockClear()
    await reapplyBrowserRouteSessionProxyCaTrust(
      ownSession,
      { host: '127.0.0.1', port: 4100 },
      { httpProxyCaPath: '' }
    )
    expect(ownSession.getVerifyProc()).toBeNull()
    expect(ownSession.closeAllConnections).toHaveBeenCalledTimes(1)

    clearBrowserRouteSessionProxyCaTrust(teammateSession)
    expect(teammateSession.getVerifyProc()).toBeNull()
  })
})
