import { rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createProxyCaTempDir, createProxyCaTestPki } from './__fixtures__/proxy-ca-fixtures'
import { setDefaultProxySessionResolver } from './electron-default-proxy-session'
import type { ProxyCaVerifyRequest } from './proxy-ca-trust'
import { applyProxySettingsToSession, ensureElectronProxyFromEnvironment } from './proxy-settings'

const pki = createProxyCaTestPki()

function createMockProxySession(resolveProxyImpl?: (url: string) => Promise<string>) {
  let installedProc:
    | ((request: ProxyCaVerifyRequest, callback: (result: number) => void) => void)
    | null = null
  return {
    getInstalledProc: () => installedProc,
    resolveProxy: vi.fn(resolveProxyImpl ?? (async () => 'DIRECT')),
    setProxy: vi.fn(async () => {}),
    closeAllConnections: vi.fn(async () => {}),
    setCertificateVerifyProc: vi.fn((proc: typeof installedProc) => {
      installedProc = proc
    })
  }
}

describe('proxy-settings CA trust lifecycle', () => {
  const tempDirs: string[] = []

  function makeCaFile(pem: string, name = 'proxy-ca.pem'): string {
    const dir = createProxyCaTempDir('orca-proxy-settings-ca-')
    tempDirs.push(dir)
    const filePath = join(dir, name)
    writeFileSync(filePath, pem)
    return filePath
  }

  beforeEach(() => {
    setDefaultProxySessionResolver(null)
  })

  afterEach(() => {
    while (tempDirs.length > 0) {
      rmSync(tempDirs.pop()!, { recursive: true, force: true })
    }
  })

  it('installs CA trust only when an explicit proxy is configured and clears it when removed', async () => {
    const caPath = makeCaFile(pki.proxyCa.cert)
    const proxySession = createMockProxySession(async () => 'DIRECT')

    // Without a configured proxy URL, a CA path alone must not install any trust override.
    await applyProxySettingsToSession(proxySession, { httpProxyCaPath: caPath }, { env: {} })
    expect(proxySession.getInstalledProc()).toBeNull()

    // Enabling a configured proxy installs the scoped verify proc.
    await applyProxySettingsToSession(
      proxySession,
      { httpProxyUrl: 'http://proxy.corp:8080', httpProxyCaPath: caPath },
      { env: {} }
    )
    expect(proxySession.getInstalledProc()).toBeTypeOf('function')

    // Removing the proxy URL clears the CA verify proc and closes pooled connections.
    proxySession.closeAllConnections.mockClear()
    await applyProxySettingsToSession(
      proxySession,
      { httpProxyUrl: '', httpProxyCaPath: caPath },
      { env: {} }
    )
    expect(proxySession.getInstalledProc()).toBeNull()
    expect(proxySession.closeAllConnections).toHaveBeenCalled()
  })

  it('closes pooled connections when only the proxy CA path is added, rotated, or cleared', async () => {
    const caPathA = makeCaFile(pki.proxyCa.cert, 'ca-a.pem')
    const caPathB = makeCaFile(pki.rootCa.cert, 'ca-b.pem')
    const proxySession = createMockProxySession(async () => 'PROXY proxy.corp:8080')

    await applyProxySettingsToSession(
      proxySession,
      { httpProxyUrl: 'http://proxy.corp:8080', httpProxyCaPath: '' },
      { env: {} }
    )
    expect(proxySession.getInstalledProc()).toBeNull()

    // Adding a CA closes existing pooled sockets even though the proxy URL did not change.
    proxySession.closeAllConnections.mockClear()
    proxySession.setProxy.mockClear()
    await applyProxySettingsToSession(
      proxySession,
      { httpProxyUrl: 'http://proxy.corp:8080', httpProxyCaPath: caPathA },
      { env: {} }
    )
    expect(proxySession.setProxy).not.toHaveBeenCalled()
    expect(proxySession.getInstalledProc()).toBeTypeOf('function')
    expect(proxySession.closeAllConnections).toHaveBeenCalledTimes(1)

    // Re-applying identical proxy + CA is a no-op and does not churn connections.
    proxySession.closeAllConnections.mockClear()
    await applyProxySettingsToSession(
      proxySession,
      { httpProxyUrl: 'http://proxy.corp:8080', httpProxyCaPath: caPathA },
      { env: {} }
    )
    expect(proxySession.closeAllConnections).not.toHaveBeenCalled()

    // Rotating to a different CA bundle closes pooled sockets.
    proxySession.closeAllConnections.mockClear()
    await applyProxySettingsToSession(
      proxySession,
      { httpProxyUrl: 'http://proxy.corp:8080', httpProxyCaPath: caPathB },
      { env: {} }
    )
    expect(proxySession.closeAllConnections).toHaveBeenCalledTimes(1)

    // Clearing the CA removes the verify proc and closes pooled sockets.
    proxySession.closeAllConnections.mockClear()
    await applyProxySettingsToSession(
      proxySession,
      { httpProxyUrl: 'http://proxy.corp:8080', httpProxyCaPath: '' },
      { env: {} }
    )
    expect(proxySession.getInstalledProc()).toBeNull()
    expect(proxySession.closeAllConnections).toHaveBeenCalledTimes(1)
  })

  it('retries closing pooled sockets after a CA-only change whose close failed', async () => {
    const caPathA = makeCaFile(pki.proxyCa.cert, 'ca-a.pem')
    const caPathB = makeCaFile(pki.rootCa.cert, 'ca-b.pem')
    const proxySession = createMockProxySession(async () => 'PROXY proxy.corp:8080')
    const withCa = (httpProxyCaPath: string) => ({
      httpProxyUrl: 'http://proxy.corp:8080',
      httpProxyCaPath
    })

    await applyProxySettingsToSession(proxySession, withCa(caPathA), { env: {} })
    proxySession.closeAllConnections.mockClear()
    proxySession.closeAllConnections.mockRejectedValueOnce(new Error('close failed'))
    // The bounded retry re-runs the same apply; it must close again instead of seeing no change.
    await applyProxySettingsToSession(proxySession, withCa(caPathB), { env: {} })
    expect(proxySession.closeAllConnections).toHaveBeenCalledTimes(2)

    proxySession.closeAllConnections.mockClear()
    await applyProxySettingsToSession(proxySession, withCa(caPathB), { env: {} })
    expect(proxySession.closeAllConnections).not.toHaveBeenCalled()
  })

  it('preserves a settings-installed proxy CA across environment proxy refreshes', async () => {
    const caPath = makeCaFile(pki.proxyCa.cert)
    const proxySession = createMockProxySession(async () => 'PROXY proxy.corp:8080')

    await applyProxySettingsToSession(
      proxySession,
      { httpProxyUrl: 'http://proxy.corp:8080', httpProxyCaPath: caPath },
      { env: {} }
    )
    const installedBefore = proxySession.getInstalledProc()
    expect(installedBefore).toBeTypeOf('function')

    proxySession.setCertificateVerifyProc.mockClear()
    await ensureElectronProxyFromEnvironment({ proxySession, env: {} })
    expect(proxySession.setCertificateVerifyProc).not.toHaveBeenCalled()
    expect(proxySession.getInstalledProc()).toBe(installedBefore)
  })
})
