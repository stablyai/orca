import { generateKeyPairSync, sign } from 'node:crypto'
import { isIP } from 'node:net'

const tlv = (tag: number, ...parts: Buffer[]): Buffer => {
  const b = Buffer.concat(parts)
  if (b.length < 0x80) {
    return Buffer.concat([Buffer.from([tag, b.length]), b])
  }
  const len: number[] = []
  for (let n = b.length; n > 0; n >>= 8) {
    len.unshift(n & 0xff)
  }
  return Buffer.concat([Buffer.from([tag, 0x80 | len.length, ...len]), b])
}

const oid = (s: string): Buffer => {
  const [a, b, ...rest] = s.split('.').map(Number)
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

export function createSelfSignedCertForHost(host: string): { key: string; cert: string } {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  const alg = tlv(0x30, oid('1.2.840.10045.4.3.2'))
  const cn = tlv(0x30, tlv(0x31, tlv(0x30, oid('2.5.4.3'), tlv(0x0c, Buffer.from(host)))))
  const san =
    isIP(host) === 4
      ? tlv(0x87, Buffer.from(host.split('.').map(Number)))
      : tlv(0x82, Buffer.from(host, 'ascii'))
  const ca = tlv(
    0x30,
    oid('2.5.29.19'),
    Buffer.from([1, 1, 0xff]),
    tlv(0x04, tlv(0x30, Buffer.from([1, 1, 0xff])))
  )
  const ext = tlv(0x30, ca, tlv(0x30, oid('2.5.29.17'), tlv(0x04, tlv(0x30, san))))
  const valid = tlv(
    0x30,
    tlv(0x17, Buffer.from('200101000000Z')),
    tlv(0x17, Buffer.from('491231235959Z'))
  )
  const tbs = tlv(
    0x30,
    tlv(0xa0, tlv(0x02, Buffer.from([2]))),
    tlv(0x02, Buffer.from([1])),
    alg,
    cn,
    valid,
    cn,
    publicKey.export({ type: 'spki', format: 'der' }),
    tlv(0xa3, ext)
  )
  const der = tlv(0x30, tbs, alg, tlv(0x03, Buffer.from([0]), sign('sha256', tbs, privateKey)))
  return {
    key: String(privateKey.export({ type: 'pkcs8', format: 'pem' })),
    cert: `-----BEGIN CERTIFICATE-----\n${der
      .toString('base64')
      .match(/.{1,64}/g)!
      .join('\n')}\n-----END CERTIFICATE-----\n`
  }
}
