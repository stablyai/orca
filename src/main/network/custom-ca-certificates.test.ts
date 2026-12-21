import { describe, expect, it } from 'vitest'
import {
  certificateChainTrustedByCustomCas,
  normalizeCustomCaPem,
  parseCustomCaCertificates
} from './custom-ca-certificates'
import {
  createCaSignedCertForHost,
  createSelfSignedCertForHost
} from './node-env-proxy-fetch.test-fixture'

const HOST = 'jira.example.internal'

describe('custom CA certificates', () => {
  it('accepts and normalizes a PEM bundle and rejects malformed input', () => {
    const { caCert, leafCert } = createCaSignedCertForHost(HOST)

    expect(parseCustomCaCertificates(`${caCert}\n${leafCert}`)).toHaveLength(2)
    expect(normalizeCustomCaPem(`  ${caCert}\n${caCert}  `)).toBe(caCert.trim())
    expect(normalizeCustomCaPem('   ')).toBeUndefined()

    expect(() => normalizeCustomCaPem('not a certificate')).toThrow(
      'Enter one or more valid PEM-encoded CA certificates.'
    )
    expect(() => normalizeCustomCaPem(`${caCert}\ntrailing text`)).toThrow(
      'Enter one or more valid PEM-encoded CA certificates.'
    )
    const badBlock = '-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----'
    expect(() => normalizeCustomCaPem(`${caCert}\n${badBlock}`)).toThrow(
      'Enter one or more valid PEM-encoded CA certificates.'
    )
  })

  it('trusts a leaf issued by a supplied CA only for the matching host and validity window', () => {
    const { caCert, leafCert } = createCaSignedCertForHost(HOST)
    const options = { leafPem: leafCert, hostname: HOST, caPem: caCert }

    expect(certificateChainTrustedByCustomCas(options)).toBe(true)
    expect(
      certificateChainTrustedByCustomCas({ ...options, hostname: 'other.example.internal' })
    ).toBe(false)
    expect(
      certificateChainTrustedByCustomCas({ ...options, now: new Date('2050-01-01T00:00:00Z') })
    ).toBe(false)
  })

  it('rejects a leaf signed by a different CA', () => {
    const { leafCert } = createCaSignedCertForHost(HOST)
    const other = createCaSignedCertForHost(HOST)

    expect(
      certificateChainTrustedByCustomCas({
        leafPem: leafCert,
        hostname: HOST,
        caPem: other.caCert
      })
    ).toBe(false)
  })

  it('accepts an explicitly trusted self-signed leaf for its host', () => {
    const selfSigned = createSelfSignedCertForHost(HOST)

    expect(
      certificateChainTrustedByCustomCas({
        leafPem: selfSigned.cert,
        hostname: HOST,
        caPem: selfSigned.cert
      })
    ).toBe(true)
  })
})
