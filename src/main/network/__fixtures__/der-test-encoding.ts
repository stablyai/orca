import type { KeyObject } from 'node:crypto'
import { isIP } from 'node:net'

/** Minimal DER encoders for hand-built test certificates. */
export const tlv = (tag: number, ...parts: Buffer[]): Buffer => {
  const body = Buffer.concat(parts)
  if (body.length < 0x80) {
    return Buffer.concat([Buffer.from([tag, body.length]), body])
  }
  const len: number[] = []
  for (let n = body.length; n > 0; n >>= 8) {
    len.unshift(n & 0xff)
  }
  return Buffer.concat([Buffer.from([tag, 0x80 | len.length, ...len]), body])
}

export const oid = (value: string): Buffer => {
  const [a, b, ...rest] = value.split('.').map(Number)
  const out = [a! * 40 + b!]
  for (const n of rest) {
    const enc = [n & 0x7f]
    for (let r = n >> 7; r > 0; r >>= 7) {
      enc.unshift((r & 0x7f) | 0x80)
    }
    out.push(...enc)
  }
  return tlv(0x06, Buffer.from(out))
}

export const dnCn = (cn: string): Buffer =>
  tlv(0x30, tlv(0x31, tlv(0x30, oid('2.5.4.3'), tlv(0x0c, Buffer.from(cn, 'utf8')))))

export function encodeIpv6Bytes(ip: string): Buffer {
  const [leftRaw, rightRaw] = ip.split('::')
  const left = leftRaw ? leftRaw.split(':').filter(Boolean) : []
  const right = rightRaw ? rightRaw.split(':').filter(Boolean) : []
  const missing = 8 - (left.length + right.length)
  const groups = [...left, ...Array<string>(missing).fill('0'), ...right]
  const out = Buffer.alloc(16)
  groups.forEach((group, index) => {
    out.writeUInt16BE(Number.parseInt(group, 16), index * 2)
  })
  return out
}

export function encodeSanExtension(
  dnsNames: readonly string[],
  ipAddresses: readonly string[]
): Buffer {
  const entries: Buffer[] = []
  for (const name of dnsNames) {
    entries.push(tlv(0x82, Buffer.from(name, 'ascii')))
  }
  for (const ip of ipAddresses) {
    if (isIP(ip) === 4) {
      entries.push(tlv(0x87, Buffer.from(ip.split('.').map(Number))))
    } else if (isIP(ip) === 6) {
      entries.push(tlv(0x87, encodeIpv6Bytes(ip)))
    }
  }
  return tlv(0x30, oid('2.5.29.17'), tlv(0x04, tlv(0x30, ...entries)))
}

export type TestNameConstraints = {
  permittedDns?: readonly string[]
  excludedDns?: readonly string[]
  /** CIDR strings such as `10.0.0.0/8`. */
  permittedIps?: readonly string[]
  /** Adds a directoryName subtree, a constraint type the proxy CA verifier does not evaluate. */
  permittedDirectoryName?: string
}

export function encodeIpConstraint(cidr: string): Buffer {
  const [address = '', prefixRaw = ''] = cidr.split('/')
  const bytes =
    isIP(address) === 6 ? encodeIpv6Bytes(address) : Buffer.from(address.split('.').map(Number))
  const mask = Buffer.alloc(bytes.length)
  for (let bit = 0; bit < Number(prefixRaw); bit += 1) {
    mask[bit >> 3]! |= 0x80 >> (bit & 7)
  }
  return tlv(0x87, bytes, mask)
}

export function encodeNameConstraintsExtension(constraints: TestNameConstraints): Buffer {
  const subtree = (name: Buffer): Buffer => tlv(0x30, name)
  const permitted = [
    ...(constraints.permittedDns ?? []).map((dns) => subtree(tlv(0x82, Buffer.from(dns, 'ascii')))),
    ...(constraints.permittedIps ?? []).map((cidr) => subtree(encodeIpConstraint(cidr))),
    ...(constraints.permittedDirectoryName
      ? [subtree(tlv(0xa4, dnCn(constraints.permittedDirectoryName)))]
      : [])
  ]
  const excluded = (constraints.excludedDns ?? []).map((dns) =>
    subtree(tlv(0x82, Buffer.from(dns, 'ascii')))
  )
  const value = tlv(
    0x30,
    ...(permitted.length ? [tlv(0xa0, ...permitted)] : []),
    ...(excluded.length ? [tlv(0xa1, ...excluded)] : [])
  )
  return tlv(0x30, oid('2.5.29.30'), Buffer.from([0x01, 0x01, 0xff]), tlv(0x04, value))
}

export function signatureAlgorithm(signingKey: KeyObject, hash: 'sha256' | 'sha1'): Buffer {
  if (signingKey.asymmetricKeyType === 'rsa') {
    const rsaOid = hash === 'sha1' ? '1.2.840.113549.1.1.5' : '1.2.840.113549.1.1.11'
    return tlv(0x30, oid(rsaOid), Buffer.from([0x05, 0x00]))
  }
  return tlv(0x30, oid(hash === 'sha1' ? '1.2.840.10045.4.1' : '1.2.840.10045.4.3.2'))
}
