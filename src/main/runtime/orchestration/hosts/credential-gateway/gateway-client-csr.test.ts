import { createPublicKey, generateKeyPairSync, verify } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { buildGatewayClientCsr } from './gateway-client-csr'

/** Reads one DER element at `at`: its tag, where its body starts and where it ends. */
function element(der: Buffer, at: number) {
  const first = der[at + 1]!
  let size = first
  let header = 2
  if (first & 0x80) {
    const count = first & 0x7f
    size = 0
    for (let i = 0; i < count; i += 1) {
      size = size * 256 + der[at + 2 + i]!
    }
    header = 2 + count
  }
  return { tag: der[at]!, body: at + header, end: at + header + size }
}

describe('buildGatewayClientCsr', () => {
  it('signs the request info with the key whose public half it carries', () => {
    const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
    // A long name forces multi-byte DER lengths.
    const pem = buildGatewayClientCsr(privateKey, publicKey, `orca-host-${'x'.repeat(200)}`)
    const der = Buffer.from(pem.replace(/-----[A-Z ]+-----|\s/g, ''), 'base64')
    const outer = element(der, 0)
    const info = element(der, outer.body)
    const algorithm = element(der, info.end)
    const signature = element(der, algorithm.end)
    expect([outer.tag, info.tag, signature.tag, outer.end]).toEqual([0x30, 0x30, 0x03, der.length])
    const signed = der.subarray(outer.body, info.end)
    const sig = der.subarray(signature.body + 1, signature.end)
    expect(verify('sha256', signed, publicKey, sig)).toBe(true)
    const spki = publicKey.export({ type: 'spki', format: 'der' })
    expect(signed.includes(spki)).toBe(true)
    const other = createPublicKey(
      generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey
    )
    expect(verify('sha256', signed, other, sig)).toBe(false)
  })
})
