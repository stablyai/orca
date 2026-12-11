import { X509Certificate } from 'node:crypto'
import { rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  createProxyCaTempDir,
  createProxyCaTestPki,
  issueCert
} from './__fixtures__/proxy-ca-fixtures'
import {
  buildProxyProbeUrlForHost,
  collectPresentedChain,
  isResolvedProxyMatchingConfigured,
  loadProxyCaBundle,
  normalizeExpectedProxyDirective,
  type ProxyCaCertificateNode
} from './proxy-ca-bundle'
import { findProxyCaSignedPath } from './proxy-ca-chain'
import {
  applyProxyCaTrustToSession,
  clearProxyCaTrustFromSession,
  decideProxyCaVerification,
  type ProxyCaVerifyRequest
} from './proxy-ca-trust'

const AUTHORITY_ERROR = 'net::ERR_CERT_AUTHORITY_INVALID'
const pki = createProxyCaTestPki()

function anchors(...pems: string[]): X509Certificate[] {
  return pems.map((pem) => new X509Certificate(pem))
}

function hasSignedPath(chainPem: string[], trusted: X509Certificate[], now?: Date): boolean {
  return findProxyCaSignedPath(chainPem, trusted, now) !== null
}

function electronCertificate(chain: string[]): ProxyCaCertificateNode {
  let node: ProxyCaCertificateNode | undefined
  for (const data of chain.toReversed()) {
    node = node ? { data, issuerCert: node } : { data }
  }
  return node ?? { data: '' }
}

describe('proxy CA trust', () => {
  const tempDirs: string[] = []

  function makeTempDir(): string {
    const dir = createProxyCaTempDir('orca-proxy-ca-')
    tempDirs.push(dir)
    return dir
  }

  afterEach(() => {
    while (tempDirs.length > 0) {
      rmSync(tempDirs.pop()!, { recursive: true, force: true })
    }
  })

  it('trusts a valid leaf signed by the configured proxy CA over a proxied connection', () => {
    expect(
      decideProxyCaVerification({
        verificationResult: AUTHORITY_ERROR,
        hostname: 'api.example.com',
        chainPem: [pki.leaf.cert],
        anchors: anchors(pki.proxyCa.cert),
        usedConfiguredProxy: true
      })
    ).toEqual({ trusted: true, reason: 'trusted-by-proxy-ca' })
  })

  it('trusts matching IPv4 and IPv6 literal IP SANs and rejects mismatched IPs', () => {
    expect(
      decideProxyCaVerification({
        verificationResult: AUTHORITY_ERROR,
        hostname: '127.0.0.1',
        chainPem: [pki.ipLeaf.cert],
        anchors: anchors(pki.proxyCa.cert),
        usedConfiguredProxy: true
      })
    ).toEqual({ trusted: true, reason: 'trusted-by-proxy-ca' })

    expect(
      decideProxyCaVerification({
        verificationResult: AUTHORITY_ERROR,
        hostname: '::1',
        chainPem: [pki.ipLeaf.cert],
        anchors: anchors(pki.proxyCa.cert),
        usedConfiguredProxy: true
      })
    ).toEqual({ trusted: true, reason: 'trusted-by-proxy-ca' })

    expect(
      decideProxyCaVerification({
        verificationResult: AUTHORITY_ERROR,
        hostname: '[::1]',
        chainPem: [pki.ipLeaf.cert],
        anchors: anchors(pki.proxyCa.cert),
        usedConfiguredProxy: true
      })
    ).toEqual({ trusted: true, reason: 'trusted-by-proxy-ca' })

    expect(
      decideProxyCaVerification({
        verificationResult: AUTHORITY_ERROR,
        hostname: '10.0.0.1',
        chainPem: [pki.ipLeaf.cert],
        anchors: anchors(pki.proxyCa.cert),
        usedConfiguredProxy: true
      })
    ).toEqual({ trusted: false, reason: 'hostname-mismatch' })
  })

  it('refuses to override when the connection did not use the configured proxy', () => {
    expect(
      decideProxyCaVerification({
        verificationResult: AUTHORITY_ERROR,
        hostname: 'api.example.com',
        chainPem: [pki.leaf.cert],
        anchors: anchors(pki.proxyCa.cert),
        usedConfiguredProxy: false
      })
    ).toEqual({ trusted: false, reason: 'not-proxied' })
  })

  it('never overrides Chromium acceptance or non-authority certificate errors', () => {
    expect(
      decideProxyCaVerification({
        verificationResult: 'net::OK',
        hostname: 'api.example.com',
        chainPem: [pki.leaf.cert],
        anchors: anchors(pki.proxyCa.cert),
        usedConfiguredProxy: true
      })
    ).toEqual({ trusted: false, reason: 'chromium-accepted' })

    for (const verificationResult of [
      'net::ERR_CERT_REVOKED',
      'net::ERR_CERT_DATE_INVALID',
      'net::ERR_CERT_COMMON_NAME_INVALID'
    ]) {
      expect(
        decideProxyCaVerification({
          verificationResult,
          hostname: 'api.example.com',
          chainPem: [pki.leaf.cert],
          anchors: anchors(pki.proxyCa.cert),
          usedConfiguredProxy: true
        })
      ).toEqual({ trusted: false, reason: 'not-authority-error' })
    }
  })

  it('rejects hostname mismatch, empty hostname, and CN-only certificates without DNS SAN', () => {
    expect(
      decideProxyCaVerification({
        verificationResult: AUTHORITY_ERROR,
        hostname: 'evil.example.net',
        chainPem: [pki.leaf.cert],
        anchors: anchors(pki.proxyCa.cert),
        usedConfiguredProxy: true
      })
    ).toEqual({ trusted: false, reason: 'hostname-mismatch' })

    expect(
      decideProxyCaVerification({
        verificationResult: AUTHORITY_ERROR,
        hostname: '',
        chainPem: [pki.leaf.cert],
        anchors: anchors(pki.proxyCa.cert),
        usedConfiguredProxy: true
      })
    ).toEqual({ trusted: false, reason: 'hostname-mismatch' })

    expect(
      decideProxyCaVerification({
        verificationResult: AUTHORITY_ERROR,
        hostname: 'api.example.com',
        chainPem: [pki.cnOnlyLeaf.cert],
        anchors: anchors(pki.proxyCa.cert),
        usedConfiguredProxy: true
      })
    ).toEqual({ trusted: false, reason: 'hostname-mismatch' })
  })

  it('rejects expired and not-yet-valid leaves, intermediates, and anchors', () => {
    expect(
      decideProxyCaVerification({
        verificationResult: AUTHORITY_ERROR,
        hostname: 'api.example.com',
        chainPem: [pki.expiredLeaf.cert],
        anchors: anchors(pki.proxyCa.cert),
        usedConfiguredProxy: true
      })
    ).toEqual({ trusted: false, reason: 'leaf-expired' })

    expect(
      decideProxyCaVerification({
        verificationResult: AUTHORITY_ERROR,
        hostname: 'api.example.com',
        chainPem: [pki.futureLeaf.cert],
        anchors: anchors(pki.proxyCa.cert),
        usedConfiguredProxy: true
      })
    ).toEqual({ trusted: false, reason: 'leaf-not-yet-valid' })

    expect(
      decideProxyCaVerification({
        verificationResult: AUTHORITY_ERROR,
        hostname: 'api.example.com',
        chainPem: [pki.leafUnderExpiredIntermediate.cert, pki.expiredIntermediateCa.cert],
        anchors: anchors(pki.rootCa.cert),
        usedConfiguredProxy: true
      })
    ).toEqual({ trusted: false, reason: 'chain-not-signed-by-ca' })

    expect(
      decideProxyCaVerification({
        verificationResult: AUTHORITY_ERROR,
        hostname: 'api.example.com',
        chainPem: [pki.leafUnderExpiredCa.cert],
        anchors: anchors(pki.expiredCa.cert),
        usedConfiguredProxy: true
      })
    ).toEqual({ trusted: false, reason: 'chain-not-signed-by-ca' })
  })

  it('rejects rogue chains, unrelated CAs, non-CA intermediates, and replayed anchors', () => {
    expect(
      decideProxyCaVerification({
        verificationResult: AUTHORITY_ERROR,
        hostname: 'api.example.com',
        chainPem: [pki.rogueLeaf.cert, pki.proxyCa.cert],
        anchors: anchors(pki.proxyCa.cert),
        usedConfiguredProxy: true
      })
    ).toEqual({ trusted: false, reason: 'chain-not-signed-by-ca' })

    expect(
      decideProxyCaVerification({
        verificationResult: AUTHORITY_ERROR,
        hostname: 'api.example.com',
        chainPem: [pki.leaf.cert],
        anchors: anchors(pki.unrelatedCa.cert),
        usedConfiguredProxy: true
      })
    ).toEqual({ trusted: false, reason: 'chain-not-signed-by-ca' })

    expect(
      hasSignedPath(
        [pki.leafUnderNonCaIntermediate.cert, pki.nonCaIntermediate.cert],
        anchors(pki.rootCa.cert)
      )
    ).toBe(false)

    expect(hasSignedPath([pki.proxyCa.cert], anchors(pki.proxyCa.cert))).toBe(false)
    expect(hasSignedPath([pki.leaf.cert], anchors(pki.leaf.cert))).toBe(false)
  })

  it('accepts multi-level chains with anchors pinned at root or intermediate, even out of order', () => {
    const chain = [pki.chainedLeaf.cert, pki.intermediateCa.cert, pki.rootCa.cert]
    expect(hasSignedPath(chain, anchors(pki.rootCa.cert))).toBe(true)
    expect(hasSignedPath(chain, anchors(pki.intermediateCa.cert))).toBe(true)
    expect(
      hasSignedPath(
        [pki.chainedLeaf.cert, pki.rootCa.cert, pki.intermediateCa.cert],
        anchors(pki.rootCa.cert)
      )
    ).toBe(true)
    expect(
      hasSignedPath(
        [pki.chainedLeaf.cert, pki.intermediateCa.cert],
        anchors(pki.intermediateCa.cert)
      )
    ).toBe(true)
    expect(hasSignedPath(chain, anchors(pki.unrelatedCa.cert))).toBe(false)
  })

  it('tries every renewed copy of a CA until one passes path policy, whatever the order', () => {
    const constrainedAnchor = issueCert({
      subjectCn: 'Renewed Proxy CA',
      isCa: true,
      nameConstraints: { permittedDns: ['other.test'] }
    })
    const openAnchor = issueCert({
      subjectCn: 'Renewed Proxy CA',
      isCa: true,
      privateKey: constrainedAnchor.privateKey
    })
    const leaf = issueCert({
      subjectCn: 'host.example.com',
      issuer: constrainedAnchor,
      isCa: false,
      dnsNames: ['host.example.com']
    })
    const decide = (chainPem: string[], trusted: X509Certificate[]) =>
      decideProxyCaVerification({
        verificationResult: AUTHORITY_ERROR,
        hostname: 'host.example.com',
        chainPem,
        anchors: trusted,
        usedConfiguredProxy: true
      })
    const trustedDecision = { trusted: true, reason: 'trusted-by-proxy-ca' }

    expect(decide([leaf.cert], anchors(constrainedAnchor.cert, openAnchor.cert))).toEqual(
      trustedDecision
    )
    expect(decide([leaf.cert], anchors(openAnchor.cert, constrainedAnchor.cert))).toEqual(
      trustedDecision
    )
    expect(decide([leaf.cert], anchors(constrainedAnchor.cert))).toEqual({
      trusted: false,
      reason: 'chain-policy-rejected'
    })

    // Same for intermediates: backtrack past a constrained copy presented first in the chain.
    const constrainedIntermediate = issueCert({
      subjectCn: 'Renewed Intermediate',
      issuer: pki.rootCa,
      isCa: true,
      nameConstraints: { permittedDns: ['other.test'] }
    })
    const openIntermediate = issueCert({
      subjectCn: 'Renewed Intermediate',
      issuer: pki.rootCa,
      isCa: true,
      privateKey: constrainedIntermediate.privateKey
    })
    const chainedLeaf = issueCert({
      subjectCn: 'host.example.com',
      issuer: constrainedIntermediate,
      isCa: false,
      dnsNames: ['host.example.com']
    })
    expect(
      decide(
        [chainedLeaf.cert, constrainedIntermediate.cert, openIntermediate.cert],
        anchors(pki.rootCa.cert)
      )
    ).toEqual(trustedDecision)
  })

  it('walks Electron chains without looping on self-signed certificates', () => {
    const selfSigned: ProxyCaCertificateNode = { data: pki.proxyCa.cert }
    selfSigned.issuerCert = selfSigned
    expect(collectPresentedChain(selfSigned)).toEqual([pki.proxyCa.cert])
    expect(collectPresentedChain(electronCertificate([pki.leaf.cert, pki.proxyCa.cert]))).toEqual([
      pki.leaf.cert,
      pki.proxyCa.cert
    ])
  })

  it('validates resolved proxy directives strictly and rejects DIRECT or mismatched proxies', () => {
    expect(normalizeExpectedProxyDirective('http://proxy.corp:8080')).toBe('PROXY proxy.corp:8080')
    expect(normalizeExpectedProxyDirective('socks5://127.0.0.1:4100')).toBe('SOCKS5 127.0.0.1:4100')
    expect(
      isResolvedProxyMatchingConfigured('PROXY proxy.corp:8080', 'http://proxy.corp:8080')
    ).toBe(true)
    expect(
      isResolvedProxyMatchingConfigured('SOCKS5 127.0.0.1:4100', 'socks5://127.0.0.1:4100')
    ).toBe(true)
    expect(isResolvedProxyMatchingConfigured('DIRECT', 'http://proxy.corp:8080')).toBe(false)
    expect(
      isResolvedProxyMatchingConfigured('PROXY proxy.corp:8080; DIRECT', 'http://proxy.corp:8080')
    ).toBe(false)
    expect(
      isResolvedProxyMatchingConfigured('PROXY other.corp:8080', 'http://proxy.corp:8080')
    ).toBe(false)
    expect(buildProxyProbeUrlForHost('api.example.com')).toBe('https://api.example.com/')
    expect(buildProxyProbeUrlForHost('::1')).toBe('https://[::1]/')
    expect(buildProxyProbeUrlForHost('evil.com/path')).toBeNull()
  })

  it('loads multi-cert bundles, ignores private key blocks, and never leaks paths or PEM content in errors', async () => {
    const dir = makeTempDir()
    const bundlePath = join(dir, 'secret-org-bundle.pem')
    writeFileSync(bundlePath, `${pki.proxyCa.key}\n${pki.proxyCa.cert}\n${pki.unrelatedCa.cert}\n`)
    const loaded = await loadProxyCaBundle(bundlePath)
    expect(loaded.error).toBeNull()
    expect(loaded.bundle?.anchors).toHaveLength(2)
    expect(loaded.bundle?.pemBlocks.every((block) => !block.includes('PRIVATE KEY'))).toBe(true)

    const missingPath = join(dir, 'private-user-dir-missing.pem')
    const missing = await loadProxyCaBundle(missingPath)
    expect(missing.bundle).toBeNull()
    expect(missing.error).not.toContain('private-user-dir-missing')
    expect(missing.error).not.toContain(dir)

    const badPath = join(dir, 'corrupt-ca.pem')
    writeFileSync(badPath, '-----BEGIN CERTIFICATE-----\nINVALID\n-----END CERTIFICATE-----\n')
    const corrupt = await loadProxyCaBundle(badPath)
    expect(corrupt.bundle).toBeNull()
    expect(corrupt.error).not.toContain('corrupt-ca')
    expect(corrupt.error).not.toContain('BEGIN CERTIFICATE')
  })

  it('applies CA trust only to requests routed through the configured proxy and rejects DIRECT bypasses', async () => {
    const dir = makeTempDir()
    const caPath = join(dir, 'ca.pem')
    writeFileSync(caPath, pki.proxyCa.cert)

    let installedProc:
      | ((request: ProxyCaVerifyRequest, callback: (result: number) => void) => void)
      | null = null
    const resolveProxy = vi.fn(async (url: string) =>
      new URL(url).hostname === 'api.example.com' ? 'PROXY proxy.corp:8080' : 'DIRECT'
    )
    const setCertificateVerifyProc = vi.fn((proc: typeof installedProc) => {
      installedProc = proc
    })

    const inactive = await applyProxyCaTrustToSession(
      { resolveProxy, setCertificateVerifyProc },
      { httpProxyCaPath: caPath },
      { proxyActive: false }
    )
    expect(inactive).toEqual({ installed: false, appliedCaKey: null })
    expect(installedProc).toBeNull()

    const active = await applyProxyCaTrustToSession(
      { resolveProxy, setCertificateVerifyProc },
      { httpProxyCaPath: caPath },
      { proxyActive: true, expectedProxy: 'http://proxy.corp:8080' }
    )
    expect(active.installed).toBe(true)
    expect(installedProc).toBeTypeOf('function')

    const invokeProc = (request: ProxyCaVerifyRequest): Promise<number> =>
      new Promise((resolve) => installedProc!(request, resolve))

    // Proxied host signed by configured CA is trusted (0).
    expect(
      await invokeProc({
        hostname: 'api.example.com',
        certificate: electronCertificate([pki.leaf.cert]),
        verificationResult: AUTHORITY_ERROR
      })
    ).toBe(0)

    // Bypassed DIRECT host is rejected (-3) even when signed by the configured CA.
    expect(
      await invokeProc({
        hostname: '127.0.0.1',
        certificate: electronCertificate([pki.ipLeaf.cert]),
        verificationResult: AUTHORITY_ERROR
      })
    ).toBe(-3)

    // Proxied host with mismatched hostname is rejected (-3).
    expect(
      await invokeProc({
        hostname: 'api.example.com',
        certificate: electronCertificate([pki.ipLeaf.cert]),
        verificationResult: AUTHORITY_ERROR
      })
    ).toBe(-3)

    // Proxied host with unrelated CA is rejected (-3).
    expect(
      await invokeProc({
        hostname: 'api.example.com',
        certificate: electronCertificate([pki.rogueLeaf.cert]),
        verificationResult: AUTHORITY_ERROR
      })
    ).toBe(-3)
  })

  it('refuses to trust a host when a port-specific bypass rule could have routed it DIRECT', async () => {
    const dir = makeTempDir()
    const caPath = join(dir, 'ca.pem')
    writeFileSync(caPath, pki.proxyCa.cert)

    let installedProc:
      | ((request: ProxyCaVerifyRequest, callback: (result: number) => void) => void)
      | null = null
    // Chromium honors `host:port` bypass rules, so only the default-port probe reports the proxy.
    const resolveProxy = vi.fn(async (url: string) =>
      new URL(url).port === '8443' ? 'DIRECT' : 'PROXY proxy.corp:8080'
    )
    const setCertificateVerifyProc = vi.fn((proc: typeof installedProc) => {
      installedProc = proc
    })
    const invokeProc = (request: ProxyCaVerifyRequest): Promise<number> =>
      new Promise((resolve) => installedProc!(request, resolve))
    const proxiedLeafRequest: ProxyCaVerifyRequest = {
      hostname: 'api.example.com',
      certificate: electronCertificate([pki.leaf.cert]),
      verificationResult: AUTHORITY_ERROR
    }

    await applyProxyCaTrustToSession(
      { resolveProxy, setCertificateVerifyProc },
      { httpProxyCaPath: caPath, httpProxyBypassRules: 'localhost;api.example.com:8443' },
      { proxyActive: true, expectedProxy: 'http://proxy.corp:8080' }
    )
    expect(await invokeProc(proxiedLeafRequest)).toBe(-3)
    expect(resolveProxy).toHaveBeenCalledWith('https://api.example.com:8443/')

    const tooManyPorts = Array.from({ length: 17 }, (_, i) => `host${i}.internal:${9000 + i}`)
    const disabled = await applyProxyCaTrustToSession(
      { resolveProxy, setCertificateVerifyProc },
      { httpProxyCaPath: caPath, httpProxyBypassRules: tooManyPorts.join(',') },
      { proxyActive: true, expectedProxy: 'http://proxy.corp:8080', onDiagnostic: () => {} }
    )
    expect(disabled).toEqual({ installed: false, appliedCaKey: null })
    expect(installedProc).toBeNull()
  })

  it('does not reinstall trust when a clear lands while an earlier apply is still reading the bundle', async () => {
    const dir = makeTempDir()
    const caPath = join(dir, 'ca.pem')
    writeFileSync(caPath, pki.proxyCa.cert)
    let installedProc: unknown = null
    const session = {
      resolveProxy: async () => 'PROXY proxy.corp:8080',
      setCertificateVerifyProc: (proc: unknown) => {
        installedProc = proc
      }
    }

    // The apply suspends on the PEM read; the synchronous clear runs before that I/O completes.
    const pendingApply = applyProxyCaTrustToSession(
      session,
      { httpProxyCaPath: caPath },
      { proxyActive: true, expectedProxy: 'http://proxy.corp:8080' }
    )
    clearProxyCaTrustFromSession(session)

    expect(await pendingApply).toEqual({ installed: false, appliedCaKey: null, superseded: true })
    expect(installedProc).toBeNull()

    // A fresh apply after the clear still installs normally.
    const fresh = await applyProxyCaTrustToSession(
      session,
      { httpProxyCaPath: caPath },
      { proxyActive: true, expectedProxy: 'http://proxy.corp:8080' }
    )
    expect(fresh.installed).toBe(true)
    expect(installedProc).toBeTypeOf('function')
  })
})
