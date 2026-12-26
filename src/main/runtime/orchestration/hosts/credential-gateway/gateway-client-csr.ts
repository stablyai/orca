import { sign, type KeyObject } from 'node:crypto'

// Minimal DER for one PKCS#10 request: the helper that signs it sets subject, SAN and usage itself,
// so the request only has to carry the public key and prove the key is held.

function length(n: number): Buffer {
  if (n < 0x80) {
    return Buffer.from([n])
  }
  const bytes: number[] = []
  for (let rest = n; rest > 0; rest >>= 8) {
    bytes.unshift(rest & 0xff)
  }
  return Buffer.from([0x80 | bytes.length, ...bytes])
}

function tlv(tag: number, ...parts: Buffer[]): Buffer {
  const body = Buffer.concat(parts)
  return Buffer.concat([Buffer.from([tag]), length(body.length), body])
}

const SEQUENCE = 0x30
const SET = 0x31
// 2.5.4.3 commonName
const OID_COMMON_NAME = Buffer.from([0x06, 0x03, 0x55, 0x04, 0x03])
// 1.2.840.10045.4.3.2 ecdsa-with-SHA256
const OID_ECDSA_SHA256 = Buffer.from([0x06, 0x08, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x04, 0x03, 0x02])

function pem(label: string, der: Buffer): string {
  const lines = der.toString('base64').match(/.{1,64}/g) ?? []
  return `-----BEGIN ${label}-----\n${lines.join('\n')}\n-----END ${label}-----\n`
}

/** A PEM certificate request for an EC P-256 key, signed with that key (ECDSA, SHA-256). */
export function buildGatewayClientCsr(
  privateKey: KeyObject,
  publicKey: KeyObject,
  commonName: string
) {
  const subject = tlv(
    SEQUENCE,
    tlv(SET, tlv(SEQUENCE, OID_COMMON_NAME, tlv(0x0c, Buffer.from(commonName, 'utf8'))))
  )
  const spki = publicKey.export({ type: 'spki', format: 'der' })
  // version 0, subject, key, no attributes ([0] empty)
  const info = tlv(
    SEQUENCE,
    Buffer.from([0x02, 0x01, 0x00]),
    subject,
    spki,
    Buffer.from([0xa0, 0x00])
  )
  const signature = sign('sha256', info, privateKey)
  const request = tlv(
    SEQUENCE,
    info,
    tlv(SEQUENCE, OID_ECDSA_SHA256),
    tlv(0x03, Buffer.from([0x00]), signature)
  )
  return pem('CERTIFICATE REQUEST', request)
}
