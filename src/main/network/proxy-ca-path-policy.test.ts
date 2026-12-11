import { X509Certificate } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { issueCert, type IssuedTestCert } from './__fixtures__/proxy-ca-fixtures'
import { checkProxyCaPathPolicy } from './proxy-ca-path-policy'
import { decideProxyCaVerification } from './proxy-ca-trust'

function path(...certs: IssuedTestCert[]): X509Certificate[] {
  return certs.map((issued) => new X509Certificate(issued.cert))
}

function leafUnder(
  issuer: IssuedTestCert,
  names: { dns?: string[]; ips?: string[] }
): IssuedTestCert {
  return issueCert({
    subjectCn: names.dns?.[0] ?? names.ips?.[0] ?? 'leaf',
    issuer,
    isCa: false,
    dnsNames: names.dns ?? [],
    ipAddresses: names.ips ?? []
  })
}

describe('proxy CA path policy', () => {
  it('accepts a modern P-256 path without constraints', () => {
    const ca = issueCert({ subjectCn: 'Policy CA', isCa: true })
    expect(checkProxyCaPathPolicy(path(leafUnder(ca, { dns: ['api.example.com'] }), ca))).toBeNull()
  })

  it('rejects SHA-1 signatures below the anchor but ignores the anchor self-signature', () => {
    const sha1Root = issueCert({ subjectCn: 'SHA-1 Root', isCa: true, signatureHash: 'sha1' })
    const modernLeaf = leafUnder(sha1Root, { dns: ['api.example.com'] })
    expect(checkProxyCaPathPolicy(path(modernLeaf, sha1Root))).toBeNull()

    const ca = issueCert({ subjectCn: 'Policy CA', isCa: true })
    const sha1Leaf = issueCert({
      subjectCn: 'api.example.com',
      issuer: ca,
      isCa: false,
      dnsNames: ['api.example.com'],
      signatureHash: 'sha1'
    })
    expect(checkProxyCaPathPolicy(path(sha1Leaf, ca))).toBe('weak-signature')
  })

  it('reads the signature algorithm from the DER when the runtime lacks signatureAlgorithmOid', () => {
    const ca = issueCert({ subjectCn: 'Policy CA', isCa: true })
    const withoutOid = (issued: IssuedTestCert): X509Certificate[] => {
      const certs = path(issued, ca)
      // Node < 24.9 has no signatureAlgorithmOid getter.
      Object.defineProperty(certs[0]!, 'signatureAlgorithmOid', { value: undefined })
      return certs
    }
    const sha1Leaf = issueCert({
      subjectCn: 'api.example.com',
      issuer: ca,
      isCa: false,
      dnsNames: ['api.example.com'],
      signatureHash: 'sha1'
    })
    expect(checkProxyCaPathPolicy(withoutOid(sha1Leaf))).toBe('weak-signature')
    expect(
      checkProxyCaPathPolicy(withoutOid(leafUnder(ca, { dns: ['api.example.com'] })))
    ).toBeNull()
  })

  it('rejects RSA keys under 2048 bits anywhere in the path, the anchor included', () => {
    const weakRoot = issueCert({ subjectCn: 'Weak Root', isCa: true, rsaModulusBits: 1024 })
    expect(
      checkProxyCaPathPolicy(path(leafUnder(weakRoot, { dns: ['api.example.com'] }), weakRoot))
    ).toBe('weak-key')

    const strongRoot = issueCert({ subjectCn: 'Strong Root', isCa: true, rsaModulusBits: 2048 })
    expect(
      checkProxyCaPathPolicy(path(leafUnder(strongRoot, { dns: ['api.example.com'] }), strongRoot))
    ).toBeNull()
  })

  it('enforces basicConstraints pathLen on every CA in the path', () => {
    const root = issueCert({ subjectCn: 'Root pathLen 0', isCa: true, pathLength: 0 })
    const intermediate = issueCert({ subjectCn: 'Intermediate', issuer: root, isCa: true })
    const leaf = leafUnder(intermediate, { dns: ['api.example.com'] })
    expect(checkProxyCaPathPolicy(path(leaf, intermediate, root))).toBe('path-length')

    const roomyRoot = issueCert({ subjectCn: 'Root pathLen 1', isCa: true, pathLength: 1 })
    const okIntermediate = issueCert({ subjectCn: 'Intermediate', issuer: roomyRoot, isCa: true })
    const okLeaf = leafUnder(okIntermediate, { dns: ['api.example.com'] })
    expect(checkProxyCaPathPolicy(path(okLeaf, okIntermediate, roomyRoot))).toBeNull()
  })

  it('does not count a self-issued key rollover CA against pathLen', () => {
    const root = issueCert({ subjectCn: 'Rollover Root', isCa: true, pathLength: 0 })
    const rollover = issueCert({ subjectCn: 'Rollover Root', issuer: root, isCa: true })
    const leaf = leafUnder(rollover, { dns: ['api.example.com'] })
    expect(checkProxyCaPathPolicy(path(leaf, rollover, root))).toBeNull()
  })

  it('applies name constraints to non-self-issued intermediates, not only the leaf', () => {
    const root = issueCert({
      subjectCn: 'Constrained Root',
      isCa: true,
      nameConstraints: { permittedDns: ['example.com'] }
    })
    const outOfScope = issueCert({
      subjectCn: 'Out Of Scope Intermediate',
      issuer: root,
      isCa: true,
      dnsNames: ['evil.test']
    })
    const leaf = leafUnder(outOfScope, { dns: ['www.example.com'] })
    expect(checkProxyCaPathPolicy(path(leaf, outOfScope, root))).toBe('name-constraints')

    const selfIssued = issueCert({
      subjectCn: 'Constrained Root',
      issuer: root,
      isCa: true,
      dnsNames: ['evil.test']
    })
    const leafUnderSelfIssued = leafUnder(selfIssued, { dns: ['www.example.com'] })
    expect(checkProxyCaPathPolicy(path(leafUnderSelfIssued, selfIssued, root))).toBeNull()
  })

  it('enforces permitted and excluded DNS subtrees, wildcards included', () => {
    const ca = issueCert({
      subjectCn: 'Constrained CA',
      isCa: true,
      nameConstraints: { permittedDns: ['corp.example'], excludedDns: ['secret.corp.example'] }
    })
    const check = (dns: string): ReturnType<typeof checkProxyCaPathPolicy> =>
      checkProxyCaPathPolicy(path(leafUnder(ca, { dns: [dns] }), ca))

    expect(check('api.corp.example')).toBeNull()
    expect(check('corp.example')).toBeNull()
    expect(check('github.com')).toBe('name-constraints')
    expect(check('evilcorp.example')).toBe('name-constraints')
    expect(check('db.secret.corp.example')).toBe('name-constraints')
    // A wildcard over corp.example also covers the excluded secret.corp.example subtree.
    expect(check('*.corp.example')).toBe('name-constraints')
    expect(check('*.api.corp.example')).toBeNull()
  })

  it('enforces permitted IP ranges, rejecting other ranges and families', () => {
    const ca = issueCert({
      subjectCn: 'IP Constrained CA',
      isCa: true,
      nameConstraints: { permittedIps: ['10.0.0.0/8'] }
    })
    expect(checkProxyCaPathPolicy(path(leafUnder(ca, { ips: ['10.1.2.3'] }), ca))).toBeNull()
    expect(checkProxyCaPathPolicy(path(leafUnder(ca, { ips: ['192.168.0.1'] }), ca))).toBe(
      'name-constraints'
    )
    expect(checkProxyCaPathPolicy(path(leafUnder(ca, { ips: ['::1'] }), ca))).toBe(
      'name-constraints'
    )
  })

  it('fails closed on name constraint types it cannot evaluate', () => {
    const ca = issueCert({
      subjectCn: 'DirName Constrained CA',
      isCa: true,
      nameConstraints: { permittedDirectoryName: 'Corp' }
    })
    expect(checkProxyCaPathPolicy(path(leafUnder(ca, { dns: ['api.example.com'] }), ca))).toBe(
      'name-constraints'
    )
  })

  it('makes the verify decision refuse a correctly signed leaf that violates name constraints', () => {
    const ca = issueCert({
      subjectCn: 'Constrained CA',
      isCa: true,
      nameConstraints: { permittedDns: ['corp.example'] }
    })
    const decide = (host: string): ReturnType<typeof decideProxyCaVerification> =>
      decideProxyCaVerification({
        verificationResult: 'net::ERR_CERT_AUTHORITY_INVALID',
        hostname: host,
        chainPem: [leafUnder(ca, { dns: [host] }).cert],
        anchors: [new X509Certificate(ca.cert)],
        usedConfiguredProxy: true
      })

    expect(decide('api.corp.example')).toEqual({ trusted: true, reason: 'trusted-by-proxy-ca' })
    expect(decide('github.com')).toEqual({ trusted: false, reason: 'chain-policy-rejected' })
  })
})
