import { generateKeyPairSync, sign, type KeyObject } from 'node:crypto'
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

function encodeName(cn: string): Buffer {
  return tlv(0x30, tlv(0x31, tlv(0x30, oid('2.5.4.3'), tlv(0x0c, Buffer.from(cn)))))
}

function encodeCertificate(options: {
  subjectCn: string
  issuerCn: string
  serial: number
  signerKey: KeyObject
  publicKeySpki: Buffer
  host?: string
  isCa: boolean
}): string {
  const alg = tlv(0x30, oid('1.2.840.10045.4.3.2'))
  const extensions: Buffer[] = []
  if (options.isCa) {
    extensions.push(
      tlv(
        0x30,
        oid('2.5.29.19'),
        Buffer.from([1, 1, 0xff]),
        tlv(0x04, tlv(0x30, Buffer.from([1, 1, 0xff])))
      )
    )
  }
  if (options.host) {
    const san =
      isIP(options.host) === 4
        ? tlv(0x87, Buffer.from(options.host.split('.').map(Number)))
        : tlv(0x82, Buffer.from(options.host, 'ascii'))
    extensions.push(tlv(0x30, oid('2.5.29.17'), tlv(0x04, tlv(0x30, san))))
  }
  const valid = tlv(
    0x30,
    tlv(0x17, Buffer.from('200101000000Z')),
    tlv(0x17, Buffer.from('491231235959Z'))
  )
  const tbs = tlv(
    0x30,
    tlv(0xa0, tlv(0x02, Buffer.from([2]))),
    tlv(0x02, Buffer.from([options.serial])),
    alg,
    encodeName(options.issuerCn),
    valid,
    encodeName(options.subjectCn),
    options.publicKeySpki,
    tlv(0xa3, tlv(0x30, ...extensions))
  )
  const der = tlv(0x30, tbs, alg, tlv(0x03, Buffer.from([0]), sign('sha256', tbs, options.signerKey)))
  return `-----BEGIN CERTIFICATE-----\n${der
    .toString('base64')
    .match(/.{1,64}/g)!
    .join('\n')}\n-----END CERTIFICATE-----\n`
}

export function createCaSignedCertForHost(host: string): {
  caCert: string
  leafCert: string
  leafKey: string
} {
  const caKeys = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  const leafKeys = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  const caName = 'Orca Test Root CA'
  const caCert = encodeCertificate({
    subjectCn: caName,
    issuerCn: caName,
    serial: 1,
    signerKey: caKeys.privateKey,
    publicKeySpki: caKeys.publicKey.export({ type: 'spki', format: 'der' }),
    isCa: true
  })
  const leafCert = encodeCertificate({
    subjectCn: host,
    issuerCn: caName,
    serial: 2,
    signerKey: caKeys.privateKey,
    publicKeySpki: leafKeys.publicKey.export({ type: 'spki', format: 'der' }),
    host,
    isCa: false
  })
  return {
    caCert,
    leafCert,
    leafKey: String(leafKeys.privateKey.export({ type: 'pkcs8', format: 'pem' }))
  }
}
