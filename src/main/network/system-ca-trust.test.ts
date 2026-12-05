import { generateKeyPairSync, sign } from 'node:crypto'
import {
  createServer as createHttpsServer,
  get as httpsGet,
  type Server as HttpsServer
} from 'node:https'
import { isIP } from 'node:net'
import tls from 'node:tls'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { WebSocket, WebSocketServer } from 'ws'
import { buildPluginWorkerEnv } from '../plugins/workers/parent-process/plugin-worker-env'
import { createSystemCaTrustController } from './system-ca-trust'

function tlv(tag: number, ...parts: Buffer[]): Buffer {
  const body = Buffer.concat(parts)
  const len: number[] = []
  if (body.length < 0x80) {
    len.push(body.length)
  } else {
    for (let rem = body.length; rem > 0; rem >>= 8) {
      len.unshift(rem & 0xff)
    }
    len.unshift(0x80 | len.length)
  }
  return Buffer.concat([Buffer.from([tag, ...len]), body])
}

function derOid(oid: string): Buffer {
  const parts = oid.split('.').map(Number)
  const out = [parts[0]! * 40 + parts[1]!]
  for (const value of parts.slice(2)) {
    const enc = [value & 0x7f]
    for (let rem = value >> 7; rem > 0; rem >>= 7) {
      enc.unshift((rem & 0x7f) | 0x80)
    }
    out.push(...enc)
  }
  return tlv(0x06, Buffer.from(out))
}

function createSelfSignedCertForHost(host: string): { key: string; cert: string } {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  const ecdsaSha256 = tlv(0x30, derOid('1.2.840.10045.4.3.2'))
  const cn = tlv(0x30, tlv(0x31, tlv(0x30, derOid('2.5.4.3'), tlv(0x0c, Buffer.from(host)))))
  const sanEntry =
    isIP(host) === 4
      ? tlv(0x87, Buffer.from(host.split('.').map(Number)))
      : tlv(0x82, Buffer.from(host, 'ascii'))
  const extensions = tlv(
    0x30,
    tlv(
      0x30,
      derOid('2.5.29.19'),
      Buffer.from([0x01, 0x01, 0xff]),
      tlv(0x04, tlv(0x30, Buffer.from([0x01, 0x01, 0xff])))
    ),
    tlv(0x30, derOid('2.5.29.17'), tlv(0x04, tlv(0x30, sanEntry)))
  )
  const tbs = tlv(
    0x30,
    tlv(0xa0, tlv(0x02, Buffer.from([2]))),
    tlv(0x02, Buffer.from([1])),
    ecdsaSha256,
    cn,
    tlv(
      0x30,
      tlv(0x17, Buffer.from('200101000000Z', 'ascii')),
      tlv(0x17, Buffer.from('491231235959Z', 'ascii'))
    ),
    cn,
    publicKey.export({ type: 'spki', format: 'der' }),
    tlv(0xa3, extensions)
  )
  const certDer = tlv(
    0x30,
    tbs,
    ecdsaSha256,
    tlv(0x03, Buffer.from([0]), sign('sha256', tbs, privateKey))
  )
  const pemBody = certDer
    .toString('base64')
    .match(/.{1,64}/g)!
    .join('\n')
  return {
    key: String(privateKey.export({ type: 'pkcs8', format: 'pem' })),
    cert: `-----BEGIN CERTIFICATE-----\n${pemBody}\n-----END CERTIFICATE-----\n`
  }
}

describe('createSystemCaTrustController', () => {
  const cleanups: (() => Promise<void> | void)[] = []

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()?.()
    }
  })

  it('is a zero-cost no-op when disabled and never touches the OS trust store', () => {
    const getCACertificates = vi.fn(() => ['CERT_A'])
    const setDefaultCACertificates = vi.fn()
    const env: NodeJS.ProcessEnv = { PATH: '/usr/bin' }
    const controller = createSystemCaTrustController({
      tlsStore: { getCACertificates, setDefaultCACertificates },
      env,
      destroyHttpsAgent: vi.fn()
    })

    expect(controller.apply(false)).toEqual({
      active: false,
      source: 'none',
      systemCertificateCount: 0
    })
    expect(controller.isActive()).toBe(false)
    expect(getCACertificates).not.toHaveBeenCalled()
    expect(setDefaultCACertificates).not.toHaveBeenCalled()
    expect(env.NODE_USE_SYSTEM_CA).toBeUndefined()
  })

  it('merges deduplicated default and system CAs, propagates NODE_USE_SYSTEM_CA to workers, and restores on disable', () => {
    const getCACertificates = vi.fn((type?: 'default' | 'system' | 'bundled' | 'extra') =>
      type === 'system' ? ['CERT_B', 'CERT_SYS'] : ['CERT_A', 'CERT_B']
    )
    const setDefaultCACertificates = vi.fn()
    const destroyHttpsAgent = vi.fn()
    const env: NodeJS.ProcessEnv = { PATH: '/usr/bin' }
    const controller = createSystemCaTrustController({
      tlsStore: { getCACertificates, setDefaultCACertificates },
      env,
      destroyHttpsAgent
    })

    expect(controller.apply(true)).toEqual({
      active: true,
      source: 'setting',
      systemCertificateCount: 2
    })
    expect(setDefaultCACertificates).toHaveBeenCalledTimes(1)
    expect(setDefaultCACertificates).toHaveBeenCalledWith(['CERT_A', 'CERT_B', 'CERT_SYS'])
    expect(env.NODE_USE_SYSTEM_CA).toBe('1')
    expect(buildPluginWorkerEnv(env, 'linux').NODE_USE_SYSTEM_CA).toBe('1')

    // Repeat enable is idempotent and does not re-read the OS store.
    expect(controller.apply(true)).toEqual({
      active: true,
      source: 'setting',
      systemCertificateCount: 2
    })
    expect(getCACertificates).toHaveBeenCalledTimes(2)

    expect(controller.apply(false)).toEqual({
      active: false,
      source: 'none',
      systemCertificateCount: 0
    })
    expect(setDefaultCACertificates).toHaveBeenLastCalledWith(['CERT_A', 'CERT_B'])
    expect(destroyHttpsAgent).toHaveBeenCalledTimes(1)
    expect(env.NODE_USE_SYSTEM_CA).toBeUndefined()
    expect(buildPluginWorkerEnv(env, 'linux').NODE_USE_SYSTEM_CA).toBeUndefined()
  })

  it('honors inherited NODE_USE_SYSTEM_CA=1 even when the setting is disabled', () => {
    const getCACertificates = vi.fn()
    const setDefaultCACertificates = vi.fn()
    const env: NodeJS.ProcessEnv = { NODE_USE_SYSTEM_CA: '1' }
    const controller = createSystemCaTrustController({
      tlsStore: { getCACertificates, setDefaultCACertificates },
      env
    })

    expect(controller.apply(false)).toEqual({
      active: true,
      source: 'env',
      systemCertificateCount: 0
    })
    expect(controller.apply(true)).toEqual({
      active: true,
      source: 'env',
      systemCertificateCount: 0
    })
    expect(env.NODE_USE_SYSTEM_CA).toBe('1')
    expect(getCACertificates).not.toHaveBeenCalled()
    expect(setDefaultCACertificates).not.toHaveBeenCalled()
  })

  it('merges system roots when NODE_USE_SYSTEM_CA=1 is adopted into env after startup', () => {
    const getCACertificates = vi.fn((type?: 'default' | 'system' | 'bundled' | 'extra') =>
      type === 'system' ? ['CERT_SYS'] : ['CERT_A']
    )
    const setDefaultCACertificates = vi.fn()
    const env: NodeJS.ProcessEnv = {}
    const controller = createSystemCaTrustController({
      tlsStore: { getCACertificates, setDefaultCACertificates },
      env
    })

    expect(controller.apply(false)).toEqual({
      active: false,
      source: 'none',
      systemCertificateCount: 0
    })

    // Simulate login-shell adoption after startup.
    env.NODE_USE_SYSTEM_CA = '1'
    expect(controller.apply(false)).toEqual({
      active: true,
      source: 'env',
      systemCertificateCount: 1
    })
    expect(setDefaultCACertificates).toHaveBeenCalledWith(['CERT_A', 'CERT_SYS'])
    expect(controller.isActive()).toBe(true)
    expect(env.NODE_USE_SYSTEM_CA).toBe('1')
  })

  it('degrades gracefully when system CA loading is unavailable or throws', () => {
    const warn = vi.fn()
    const unsupported = createSystemCaTrustController({
      tlsStore: {},
      env: {},
      warn
    })
    expect(unsupported.apply(true)).toEqual({
      active: false,
      source: 'unsupported',
      systemCertificateCount: 0
    })
    expect(warn).toHaveBeenCalledTimes(1)

    const failing = createSystemCaTrustController({
      tlsStore: {
        getCACertificates: (type) => {
          if (type === 'system') {
            throw new Error('keychain locked')
          }
          return ['CERT_A']
        },
        setDefaultCACertificates: vi.fn()
      },
      env: {},
      warn
    })
    expect(failing.apply(true)).toEqual({
      active: false,
      source: 'error',
      systemCertificateCount: 0
    })
    expect(failing.isActive()).toBe(false)
  })

  it('applies custom root CAs live to real fetch and WebSocket connections while keeping strict TLS verification', async () => {
    const baseline = tls.getCACertificates('default')
    cleanups.push(() => {
      tls.setDefaultCACertificates(baseline)
    })

    const { key, cert } = createSelfSignedCertForHost('127.0.0.1')
    const server: HttpsServer = createHttpsServer({ key, cert }, (_req, res) => {
      res.writeHead(200, { connection: 'close' })
      res.end('ok')
    })
    const wss = new WebSocketServer({ server })
    wss.on('connection', (socket) => {
      socket.send('ws-ok')
      socket.close()
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    cleanups.push(async () => {
      wss.close()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    })

    const address = server.address()
    if (!address || typeof address === 'string') {
      throw new Error('Expected TCP server address')
    }
    const baseUrl = `https://127.0.0.1:${address.port}/`
    const wsUrl = `wss://127.0.0.1:${address.port}/`

    const env: NodeJS.ProcessEnv = {}
    const controller = createSystemCaTrustController({
      tlsStore: {
        getCACertificates: (type) => (type === 'system' ? [cert] : baseline),
        setDefaultCACertificates: (certs) => tls.setDefaultCACertificates(certs)
      },
      env
    })

    // Before enabling: strict TLS rejects the untrusted self-signed cert.
    await expect(fetch(baseUrl)).rejects.toHaveProperty('cause.code', 'DEPTH_ZERO_SELF_SIGNED_CERT')
    await expect(
      new Promise<string>((resolve, reject) => {
        const ws = new WebSocket(wsUrl)
        ws.once('message', (data) => resolve(String(data)))
        ws.once('error', reject)
      })
    ).rejects.toHaveProperty('code', 'DEPTH_ZERO_SELF_SIGNED_CERT')

    // Enabling applies live to both fetch and WebSocket without restart.
    expect(controller.apply(true).active).toBe(true)
    const response = await fetch(baseUrl)
    expect(await response.text()).toBe('ok')
    const wsMessage = await new Promise<string>((resolve, reject) => {
      const ws = new WebSocket(wsUrl)
      ws.once('message', (data) => resolve(String(data)))
      ws.once('error', reject)
    })
    expect(wsMessage).toBe('ws-ok')

    // Hostname verification stays strictly enforced (SAN is 127.0.0.1, not wrong.example.test).
    await expect(
      new Promise<void>((resolve, reject) => {
        const req = httpsGet(
          {
            host: '127.0.0.1',
            port: address.port,
            servername: 'wrong.example.test',
            headers: { host: 'wrong.example.test' }
          },
          (res) => {
            res.resume()
            resolve()
          }
        )
        req.on('error', reject)
      })
    ).rejects.toHaveProperty('code', 'ERR_TLS_CERT_ALTNAME_INVALID')

    // Disabling revokes the added CA live for new handshakes.
    expect(controller.apply(false).active).toBe(false)
    await expect(
      new Promise<string>((resolve, reject) => {
        const ws = new WebSocket(wsUrl)
        ws.once('message', (data) => resolve(String(data)))
        ws.once('error', reject)
      })
    ).rejects.toHaveProperty('code', 'DEPTH_ZERO_SELF_SIGNED_CERT')
  })
})
