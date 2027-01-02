import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto'
import { BROWSER_PROXY_HOST } from './browser-proxy-host'

function der(tag: number, ...parts: Buffer[]): Buffer {
  const data = Buffer.concat(parts)
  const length = data.length
  const size =
    length < 128 ? [length] : length < 256 ? [0x81, length] : [0x82, length >> 8, length & 255]
  return Buffer.concat([Buffer.from([tag, ...size]), data])
}

function sequence(...parts: Buffer[]): Buffer {
  return der(0x30, ...parts)
}

function oid(hex: string): Buffer {
  return der(6, Buffer.from(hex, 'hex'))
}

function time(date: Date): Buffer {
  const utc = `${date.toISOString().slice(0, 19).replace(/[-:T]/g, '')}Z`
  return date.getUTCFullYear() < 2050
    ? der(0x17, Buffer.from(utc.slice(2)))
    : der(0x18, Buffer.from(utc))
}

function generateCertificate() {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  const name = sequence(
    der(0x31, sequence(oid('550403'), der(12, Buffer.from(BROWSER_PROXY_HOST))))
  )
  const algorithm = sequence(oid('2a8648ce3d040302')) // ecdsa-with-SHA256
  const altNames = sequence(
    der(0x82, Buffer.from(BROWSER_PROXY_HOST)),
    der(0x87, Buffer.from([127, 0, 0, 1]))
  )
  const extensions = sequence(
    sequence(oid('551d11'), der(4, altNames)),
    sequence(oid('551d25'), der(4, sequence(oid('2b06010505070301')))) // serverAuth
  )
  const now = Date.now()
  const body = sequence(
    der(0xa0, der(2, Buffer.from([2]))), // X.509 v3
    der(2, Buffer.from([1]), randomBytes(15)),
    algorithm,
    name,
    sequence(time(new Date(now - 60_000)), time(new Date(now + 365 * 86_400_000))),
    name,
    publicKey.export({ type: 'spki', format: 'der' }),
    der(0xa3, extensions)
  )
  const bytes = sequence(
    body,
    algorithm,
    der(3, Buffer.from([0]), sign('sha256', body, privateKey))
  )
  return {
    key: privateKey.export({ type: 'pkcs8', format: 'pem' }),
    cert: `-----BEGIN CERTIFICATE-----\n${bytes
      .toString('base64')
      .match(/.{1,64}/g)
      ?.join('\n')}\n-----END CERTIFICATE-----\n`,
    fingerprint: `sha256/${createHash('sha256').update(bytes).digest('base64')}`
  }
}

let identity: ReturnType<typeof generateCertificate> | undefined

export function browserProxyCertificate(): ReturnType<typeof generateCertificate> {
  return (identity ??= generateCertificate())
}
