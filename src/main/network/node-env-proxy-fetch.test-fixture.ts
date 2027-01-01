import { generateKeyPairSync, sign, type KeyPairKeyObjectResult } from 'node:crypto'
import {
  createServer as createHttpServer,
  type IncomingMessage,
  type Server,
  type ServerResponse
} from 'node:http'
import { createServer as createHttpsServer, type Server as HttpsServer } from 'node:https'
import { connect as netConnect, isIP, type Socket } from 'node:net'
import * as tls from 'node:tls'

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

type CertName = { host: string; keys: KeyPairKeyObjectResult }

const createCertName = (host: string): CertName => ({
  host,
  keys: generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
})

const commonName = (name: string): Buffer =>
  tlv(0x30, tlv(0x31, tlv(0x30, oid('2.5.4.3'), tlv(0x0c, Buffer.from(name)))))

function issueCert({ host, keys }: CertName, issuer: CertName): string {
  const alg = tlv(0x30, oid('1.2.840.10045.4.3.2'))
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
    commonName(issuer.host),
    valid,
    commonName(host),
    keys.publicKey.export({ type: 'spki', format: 'der' }),
    tlv(0xa3, ext)
  )
  const signature = sign('sha256', tbs, issuer.keys.privateKey)
  const der = tlv(0x30, tbs, alg, tlv(0x03, Buffer.from([0]), signature))
  return `-----BEGIN CERTIFICATE-----\n${der
    .toString('base64')
    .match(/.{1,64}/g)!
    .join('\n')}\n-----END CERTIFICATE-----\n`
}

const exportKey = ({ keys }: CertName): string =>
  String(keys.privateKey.export({ type: 'pkcs8', format: 'pem' }))

export function createSelfSignedCertForHost(host: string): { key: string; cert: string } {
  const name = createCertName(host)
  return { key: exportKey(name), cert: issueCert(name, name) }
}

/** A server certificate whose root also exists as a copy signed by an older, absent root. */
export function createCrossSignedChainForHost(host: string): {
  key: string
  cert: string
  root: string
  crossSignedRoot: string
} {
  const server = createCertName(host)
  const root = createCertName('Current Root')
  return {
    key: exportKey(server),
    cert: issueCert(server, root),
    root: issueCert(root, root),
    crossSignedRoot: issueCert(root, createCertName('Older Root'))
  }
}

export type Cleanups = (() => Promise<void> | void)[]

export const PROXY_ENV_KEYS = [
  'HTTPS_PROXY',
  'https_proxy',
  'HTTP_PROXY',
  'http_proxy',
  'ALL_PROXY',
  'all_proxy',
  'NO_PROXY',
  'no_proxy'
] as const

export function listen(server: Server | HttpsServer, cleanups: Cleanups): Promise<number> {
  const sockets = new Set<Socket>()
  server.on('connection', (socket) => {
    sockets.add(socket)
    socket.once('close', () => sockets.delete(socket))
  })
  return new Promise((resolve, reject) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address()
      if (!addr || typeof addr === 'string') {
        reject(new Error('Expected TCP address'))
        return
      }
      cleanups.push(() => {
        sockets.forEach((socket) => socket.destroy())
        return new Promise<void>((done) => server.close(() => done()))
      })
      resolve(addr.port)
    })
  })
}

export async function startHttpsServer(
  host: string,
  handler: (req: IncomingMessage, res: ServerResponse) => void,
  cleanups: Cleanups
): Promise<number> {
  const { key, cert } = createSelfSignedCertForHost(host)
  const port = await listen(createHttpsServer({ key, cert }, handler), cleanups)
  const defaultCas = tls.getCACertificates('default')
  tls.setDefaultCACertificates([...defaultCas, cert])
  cleanups.push(() => tls.setDefaultCACertificates(defaultCas))
  return port
}

export async function startConnectProxy(
  routes: Readonly<Record<string, number>>,
  cleanups: Cleanups,
  onHttp?: (req: IncomingMessage, res: ServerResponse) => void
): Promise<{ port: number; connects: string[]; httpUrls: string[] }> {
  const connects: string[] = []
  const httpUrls: string[] = []
  const server = createHttpServer((req, res) => {
    httpUrls.push(req.url ?? '')
    if (onHttp) {
      onHttp(req, res)
    } else {
      res.writeHead(405).end()
    }
  })
  server.on('connect', (req, client: Socket, head) => {
    const authority = req.url ?? ''
    connects.push(authority)
    const targetPort = routes[authority]
    if (!targetPort) {
      client.write('HTTP/1.1 502 Bad Gateway\r\n\r\n')
      client.destroy()
      return
    }
    const upstream = netConnect(targetPort, '127.0.0.1', () => {
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n')
      if (head.length > 0) {
        upstream.write(head)
      }
      upstream.pipe(client)
      client.pipe(upstream)
    })
    upstream.on('error', () => client.destroy())
    client.on('error', () => upstream.destroy())
  })
  return { port: await listen(server, cleanups), connects, httpUrls }
}
