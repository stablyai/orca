import { getEventListeners } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import nacl from 'tweetnacl'
import { WebSocketServer, type WebSocket } from 'ws'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { E2EEChannel } from './e2ee-channel'
import { sendRemoteRuntimeRequestOnSocket } from '../../../../../shared/remote-runtime/requests/remote-runtime-request-socket'
import { subscribeRemoteRuntimeTransport } from '../../../../../shared/remote-runtime/requests/remote-runtime-subscription-transport'
import { createRemoteRuntimeClientHandshake } from '../../../../../shared/remote-runtime/remote-runtime-client-framing'
import { openRemoteRuntimeWebSocket } from '#shared/remote-runtime/requests/remote-runtime-request-websocket'
import {
  configureRemoteRuntimeE2EEV2HostLatch,
  remoteRuntimeE2EEV2HostLatchStore
} from '../../../../../shared/remote-runtime/e2ee/node/remote-runtime-e2ee-v2-host-latch'
import type { PairedRuntimeConnection } from '../../../../../shared/remote-runtime/pairing/paired-runtime-connection'
import type * as AuthValidation from './mobile-e2ee-auth-validation'
import {
  E2EE_V2_AES256GCM_RUNTIME_CAPABILITY,
  E2EE_V2_TOKEN_CAPABILITIES_RUNTIME_CAPABILITY
} from '../../../../../shared/remote-runtime/pairing/device-key-capability'

// Hosts released between v2 and capability-carrying v2 token auth refused the extra field.
const TOKEN_FOR_HOST_WITHOUT_V2_TOKEN_CAPABILITIES = 'device-token-v2-exact'
vi.mock('./mobile-e2ee-auth-validation', async (importOriginal) => {
  const actual = await importOriginal<typeof AuthValidation>()
  return {
    ...actual,
    authenticateMobileE2EE: (args: Parameters<typeof actual.authenticateMobileE2EE>[0]) => {
      const auth = JSON.parse(args.plaintext)
      return args.v2Session &&
        auth.deviceToken === TOKEN_FOR_HOST_WITHOUT_V2_TOKEN_CAPABILITIES &&
        auth.clientCapabilities !== undefined
        ? ({ ok: false, code: 'bad_auth' } as const)
        : actual.authenticateMobileE2EE(args)
    }
  }
})

type HostKind = 'current' | 'v2-without-aes-gcm' | 'v2-without-token-capabilities' | 'pre-v2'
type TestHost = {
  connection: PairedRuntimeConnection
  authFramings: ('legacy' | 'v2')[]
  capabilities: unknown[]
  requests: string[]
  rejectedCiphersHellos: () => number
  clientCount: () => number
  closeClients: (code: number, reason: string) => void
  close: () => Promise<void>
}

const openHosts: TestHost[] = []
let userDataPath = ''

async function startHost(kind: HostKind, keyPair = nacl.box.keyPair()): Promise<TestHost> {
  const publicKeyB64 = Buffer.from(keyPair.publicKey).toString('base64')
  const token =
    kind === 'v2-without-token-capabilities'
      ? TOKEN_FOR_HOST_WITHOUT_V2_TOKEN_CAPABILITIES
      : 'device-token'
  const authFramings: TestHost['authFramings'] = []
  const capabilities: unknown[] = []
  const requests: string[] = []
  let rejectedCiphersHellos = 0
  const hostCapabilities =
    kind === 'current'
      ? [E2EE_V2_TOKEN_CAPABILITIES_RUNTIME_CAPABILITY, E2EE_V2_AES256GCM_RUNTIME_CAPABILITY]
      : kind === 'v2-without-aes-gcm'
        ? [E2EE_V2_TOKEN_CAPABILITIES_RUNTIME_CAPABILITY]
        : []
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 })
  server.on('connection', (ws: WebSocket) => {
    let sawHello = false
    const channel = new E2EEChannel(ws, {
      serverSecretKey: keyPair.secretKey,
      resolveAuthenticatedDevice: (candidate) =>
        candidate === token
          ? {
              deviceId: 'device-1',
              scope: 'runtime',
              clientId: candidate,
              callerFingerprint: 'fingerprint',
              credentialRevision: 0,
              deviceToken: candidate
            }
          : null,
      onReady: (ready) => {
        authFramings.push(ready.transcriptHashB64 ? 'v2' : 'legacy')
        capabilities.push(ready.capabilitySource.current)
      },
      onError: (code, reason) => ws.close(code, reason)
    })
    channel.onMessage((plaintext, reply) => {
      const { id, method } = JSON.parse(plaintext)
      requests.push(`${method} over ${channel.transcriptHashB64 ? 'v2' : 'legacy'}`)
      const result =
        method === 'status.get' ? { runtimeId: 'r', capabilities: hostCapabilities } : 'pong'
      reply(JSON.stringify({ id, ok: true, result, _meta: { runtimeId: 'r' } }))
    })
    ws.on('message', (data: Buffer) => {
      const text = data.toString()
      if (!sawHello) {
        sawHello = true
        const hello = JSON.parse(text)
        // A host from before v2 rejects a hello without a legacy public key; a pre-AES-GCM v2 host rejects `ciphers`.
        if (kind === 'pre-v2' && !hello.publicKeyB64) {
          ws.close(4001, 'Invalid e2ee_hello')
          return
        }
        if (kind === 'v2-without-aes-gcm' && hello.capabilities?.ciphers !== undefined) {
          rejectedCiphersHellos += 1
          ws.close(4001, 'Invalid e2ee_hello')
          return
        }
      }
      channel.handleRawMessage(text)
    })
  })
  await new Promise<void>((resolve) => server.once('listening', resolve))
  const address = server.address()
  const port = typeof address === 'object' && address ? address.port : 0
  const host: TestHost = {
    connection: {
      endpoint: `ws://127.0.0.1:${port}`,
      hostPublicKeyB64: publicKeyB64,
      credential: { kind: 'token', deviceToken: token }
    },
    authFramings,
    capabilities,
    requests,
    rejectedCiphersHellos: () => rejectedCiphersHellos,
    clientCount: () => server.clients.size,
    closeClients: (code, reason) => {
      for (const client of server.clients) {
        client.close(code, reason)
      }
    },
    close: () =>
      new Promise((resolve) => {
        for (const client of server.clients) {
          client.terminate()
        }
        server.close(() => resolve())
      })
  }
  openHosts.push(host)
  return host
}

function ping(host: TestHost): Promise<unknown> {
  return sendRemoteRuntimeRequestOnSocket(
    host.connection,
    'status.ping',
    undefined,
    5_000,
    undefined,
    undefined,
    undefined,
    ['test.capability.v1'],
    undefined,
    undefined
  ).then((response) => (response.ok ? response.result : response.error))
}

beforeEach(() => {
  userDataPath = mkdtempSync(join(tmpdir(), 'orca-e2ee-v2-latch-'))
  configureRemoteRuntimeE2EEV2HostLatch(userDataPath)
})

afterEach(async () => {
  await Promise.all(openHosts.splice(0).map((host) => host.close()))
  configureRemoteRuntimeE2EEV2HostLatch(null)
  rmSync(userDataPath, { recursive: true, force: true })
})

describe('remote runtime client E2EE framing', () => {
  it('fails only the pending dial if another connection authenticates v2 before open', async () => {
    const host = await startHost('current')
    const result = Promise.withResolvers<string>()
    const onOpen = vi.fn()
    const opened = openRemoteRuntimeWebSocket(host.connection, {
      onOpen,
      onFrame: () => {},
      onClose: () => result.resolve('closed'),
      onError: (_, error) => result.resolve(error.code)
    })
    if (!opened.ok) {
      throw opened.error
    }
    try {
      remoteRuntimeE2EEV2HostLatchStore().latch(host.connection.hostPublicKeyB64)
      await expect(result.promise).resolves.toBe('remote_runtime_unavailable')
      expect(onOpen).not.toHaveBeenCalled()
      expect(host.authFramings).toEqual([])
    } finally {
      opened.socket.cleanup()
      opened.socket.ws.terminate()
    }
  })

  it('falls back to legacy for a host from before v2 without failing the request', async () => {
    const host = await startHost('pre-v2')

    await expect(ping(host)).resolves.toBe('pong')
    await expect(ping(host)).resolves.toBe('pong')

    expect(host.authFramings).toEqual(['legacy', 'legacy'])
    expect(host.capabilities[0]).toContain('test.capability.v1')
    expect(createRemoteRuntimeClientHandshake(host.connection.hostPublicKeyB64).framing).toBe(
      'legacy'
    )
  })

  it('retries the first dedicated subscription with XSalsa20 when a rolled-back v2 host rejects cached AES-GCM', async () => {
    const keyPair = nacl.box.keyPair()
    const current = await startHost('current', keyPair)
    const preflight = await sendRemoteRuntimeRequestOnSocket(
      current.connection,
      'status.ping',
      undefined,
      5_000,
      undefined,
      () => {}
    )
    expect(preflight.ok).toBe(true)
    await current.close()

    const rolledBack = await startHost('v2-without-aes-gcm', keyPair)
    const subscription = await subscribeRemoteRuntimeTransport(
      rolledBack.connection,
      'test.subscribe',
      undefined,
      5_000,
      {
        onResponse: () => {},
        onError: () => {}
      }
    )
    subscription.close()

    expect(rolledBack.rejectedCiphersHellos()).toBe(1)
    expect(rolledBack.authFramings).toEqual(['v2'])
  })

  it('finishes stream cleanup and notifies close once when a consumer throws in onError', async () => {
    const host = await startHost('current')
    const controller = new AbortController()
    const closed = Promise.withResolvers<void>()
    let closeCalls = 0
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      let handle: Awaited<ReturnType<typeof subscribeRemoteRuntimeTransport>> | undefined
      handle = await subscribeRemoteRuntimeTransport(
        host.connection,
        'test.subscribe',
        undefined,
        5_000,
        {
          onResponse: () => {
            throw new Error('consumer frame failure')
          },
          onError: () => {
            throw new Error('consumer onError failure')
          },
          onClose: () => {
            closeCalls += 1
            handle?.close()
            closed.resolve()
          }
        },
        { signal: controller.signal }
      )
      await closed.promise
      await vi.waitFor(() => expect(host.clientCount()).toBe(0))
      expect(closeCalls).toBe(1)
      expect(getEventListeners(controller.signal, 'abort')).toHaveLength(0)
      expect(warn).toHaveBeenCalledTimes(1)
    } finally {
      warn.mockRestore()
    }
  })

  it('contains a throwing consumer onClose when the host closes the stream', async () => {
    const host = await startHost('current')
    const controller = new AbortController()
    const replied = Promise.withResolvers<void>()
    const closeCalled = Promise.withResolvers<void>()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      await subscribeRemoteRuntimeTransport(
        host.connection,
        'test.subscribe',
        undefined,
        5_000,
        {
          onResponse: () => replied.resolve(),
          onError: () => {},
          onClose: () => {
            closeCalled.resolve()
            throw new Error('consumer onClose failure')
          }
        },
        { signal: controller.signal }
      )
      await replied.promise
      host.closeClients(1012, 'restarting')
      await closeCalled.promise
      await vi.waitFor(() => expect(host.clientCount()).toBe(0))
      expect(getEventListeners(controller.signal, 'abort')).toHaveLength(0)
      expect(warn).toHaveBeenCalledTimes(1)
    } finally {
      warn.mockRestore()
    }
  })
})
