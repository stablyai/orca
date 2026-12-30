import { createServer } from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import nacl from 'tweetnacl'
import { WebSocketServer, type WebSocket } from 'ws'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { E2EEChannel } from './e2ee-channel'
import { sendRemoteRuntimeRequestOnSocket } from '../../../../../shared/remote-runtime/requests/remote-runtime-request-socket'
import { sendRemoteRuntimeRequestOnOwnSocket } from '#shared/remote-runtime/requests/remote-runtime-request-own-socket'
import { subscribeRemoteRuntimeTransport } from '../../../../../shared/remote-runtime/requests/remote-runtime-subscription-transport'
import { RemoteRuntimeSharedControlConnection } from '#shared/remote-runtime/control/remote-runtime-shared-control-connection'
import { directRuntimeChannelOpener } from '#shared/remote-runtime/control/remote-runtime-direct-authenticated-channel'
import { RemoteRuntimeRequestConnection } from '#shared/remote-runtime/requests/remote-runtime-request-connection'
import { openRemoteRuntimePassthroughSocket } from '#shared/remote-runtime/remote-runtime-passthrough-socket'
import { createRemoteRuntimeClientHandshake } from '../../../../../shared/remote-runtime/remote-runtime-client-framing'
import { remoteRuntimeReadyError } from '#shared/remote-runtime/requests/remote-runtime-request-frames'
import { isRecord } from '#shared/validation/record'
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
type Barrier = { promise: Promise<void>; release: () => void }
type HostHooks = {
  holdUpgrade?: (connIndex: number) => Promise<void> | void
  beforeReply?: (connIndex: number, outboundIndex: number) => Promise<void> | void
  onHello?: (args: {
    connIndex: number
    hello: Record<string, unknown>
    ws: WebSocket
  }) => boolean | void
}
type TestHost = {
  connection: PairedRuntimeConnection
  authFramings: ('legacy' | 'v2')[]
  capabilities: unknown[]
  requests: string[]
  rawMessagesByConn: Map<number, string[]>
  connectionCount: () => number
  openClients: () => number
  rejectedCiphersHellos: () => number
  close: () => Promise<void>
}

function createBarrier(): Barrier {
  let release!: () => void
  const promise = new Promise<void>((resolve) => {
    release = resolve
  })
  return { promise, release }
}

const openHosts: TestHost[] = []
let userDataPath = ''

async function startHost(
  kind: HostKind,
  keyPair = nacl.box.keyPair(),
  hooks?: HostHooks
): Promise<TestHost> {
  const publicKeyB64 = Buffer.from(keyPair.publicKey).toString('base64')
  const token =
    kind === 'v2-without-token-capabilities'
      ? TOKEN_FOR_HOST_WITHOUT_V2_TOKEN_CAPABILITIES
      : 'device-token'
  const authFramings: TestHost['authFramings'] = []
  const capabilities: unknown[] = []
  const requests: string[] = []
  const rawMessagesByConn = new Map<number, string[]>()
  let connectionCount = 0
  let rejectedCiphersHellos = 0
  const hostCapabilities =
    kind === 'current'
      ? [E2EE_V2_TOKEN_CAPABILITIES_RUNTIME_CAPABILITY, E2EE_V2_AES256GCM_RUNTIME_CAPABILITY]
      : kind === 'v2-without-aes-gcm'
        ? [E2EE_V2_TOKEN_CAPABILITIES_RUNTIME_CAPABILITY]
        : []
  const httpServer = createServer()
  const server = new WebSocketServer({ noServer: true })
  httpServer.on('upgrade', (req, socket, head) => {
    const connIndex = ++connectionCount
    void Promise.resolve(hooks?.holdUpgrade?.(connIndex)).then(() => {
      if (socket.destroyed) {
        return
      }
      server.handleUpgrade(req, socket, head, (ws) => {
        server.emit('connection', ws, req, connIndex)
      })
    })
  })
  server.on('connection', (ws: WebSocket, _req: unknown, connIndex: number) => {
    const rawMessages: string[] = []
    rawMessagesByConn.set(connIndex, rawMessages)
    if (hooks?.beforeReply) {
      let outboundIndex = 0
      let sendChain = Promise.resolve()
      const origSend = ws.send.bind(ws)
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: wraps ws.send preserving its overload signature for test barrier pausing.
      ws.send = ((...args: unknown[]) => {
        const idx = outboundIndex++
        sendChain = sendChain.then(async () => {
          await hooks.beforeReply?.(connIndex, idx)
          if (ws.readyState === ws.OPEN) {
            Reflect.apply(origSend, ws, args)
          }
        })
      }) as WebSocket['send']
    }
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
      rawMessages.push(text)
      if (!sawHello) {
        sawHello = true
        const parsedHello: unknown = JSON.parse(text)
        const hello: Record<string, unknown> = isRecord(parsedHello) ? parsedHello : {}
        if (hooks?.onHello?.({ connIndex, hello, ws })) {
          return
        }
        // A host from before v2 rejects a hello without a legacy public key; a pre-AES-GCM v2 host rejects `ciphers`.
        if (kind === 'pre-v2' && !hello.publicKeyB64) {
          ws.close(4001, 'Invalid e2ee_hello')
          return
        }
        if (
          kind === 'v2-without-aes-gcm' &&
          isRecord(hello.capabilities) &&
          hello.capabilities.ciphers !== undefined
        ) {
          rejectedCiphersHellos += 1
          ws.close(4001, 'Invalid e2ee_hello')
          return
        }
      }
      channel.handleRawMessage(text)
    })
  })
  await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', resolve))
  const address = httpServer.address()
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
    rawMessagesByConn,
    connectionCount: () => connectionCount,
    openClients: () => server.clients.size,
    rejectedCiphersHellos: () => rejectedCiphersHellos,
    close: () =>
      new Promise((resolve) => {
        for (const client of server.clients) {
          client.terminate()
        }
        server.close(() => httpServer.close(() => resolve()))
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

  it('probes v2 on first-contact subscriptions and falls back cleanly for older hosts', async () => {
    for (const kind of ['current', 'pre-v2', 'v2-without-token-capabilities'] as const) {
      const host = await startHost(kind)
      const received: unknown[] = []
      const done = createBarrier()
      const sub = await subscribeRemoteRuntimeTransport(
        host.connection,
        'test.subscribe',
        undefined,
        5_000,
        {
          onResponse: (r) => {
            received.push(r)
            done.release()
          },
          onError: (err) => {
            throw err
          }
        }
      )
      await done.promise
      sub.close()
      expect(host.authFramings).toEqual([kind === 'current' ? 'v2' : 'legacy'])
      expect(received).toHaveLength(1)
    }
  })

  it.each(['hello', 'ready', 'auth-reply'] as const)(
    'replaces superseded legacy RemoteRuntimeSharedControlConnection with v2 at %s stage',
    async (stage) => {
      const paused = createBarrier()
      const release = createBarrier()
      const host = await startHost('current', nacl.box.keyPair(), {
        holdUpgrade:
          stage === 'hello'
            ? (conn) => {
                if (conn === 1) {
                  paused.release()
                  return release.promise
                }
                return undefined
              }
            : undefined,
        beforeReply:
          stage === 'ready' || stage === 'auth-reply'
            ? (conn, outbound) => {
                const target = stage === 'ready' ? 0 : 1
                if (conn === 1 && outbound === target) {
                  paused.release()
                  return release.promise
                }
                return undefined
              }
            : undefined
      })
      const shared = new RemoteRuntimeSharedControlConnection(host.connection)
      const reqPromise = shared.request('status.ping', undefined, 5_000)
      await paused.promise
      await expect(ping(host)).resolves.toBe('pong')
      release.release()

      const res = await reqPromise
      shared.close()
      expect(res.ok).toBe(true)
      expect(host.requests.filter((r) => r.startsWith('status.ping'))).toEqual([
        'status.ping over v2',
        'status.ping over v2'
      ])
      if (stage !== 'auth-reply') {
        expect(host.rawMessagesByConn.get(1)?.length ?? 0).toBeLessThanOrEqual(
          stage === 'hello' ? 0 : 1
        )
      }
    }
  )

  it('replaces superseded legacy direct channel at sealAuth without duplicate open or close callbacks', async () => {
    const host = await startHost('current')
    let opens = 0
    let closes = 0
    const authed = createBarrier()
    let latchedOnce = false
    const opener = directRuntimeChannelOpener(host.connection, { clientCapabilities: [] })
    const opened = opener({
      onTransportOpen: () => {
        opens += 1
      },
      onAuthenticating: () => {
        if (!latchedOnce) {
          latchedOnce = true
          remoteRuntimeE2EEV2HostLatchStore().latch(host.connection.hostPublicKeyB64)
        }
      },
      onAuthenticated: () => authed.release(),
      onText: () => {},
      onBinary: () => {},
      onAnswer: () => {},
      onClosed: () => {
        closes += 1
      }
    })
    expect(opened.ok).toBe(true)
    await authed.promise
    if (opened.ok) {
      opened.channel.close()
    }
    expect(opens).toBe(1)
    expect(closes).toBe(0)
    expect(host.rawMessagesByConn.get(1)).toHaveLength(1)
    expect(host.authFramings).toEqual(['v2'])
  })

  it.each(['hello', 'ready', 'auth-reply'] as const)(
    'replaces superseded legacy RemoteRuntimeRequestConnection at %s stage while retaining surviving waiter',
    async (stage) => {
      const paused = createBarrier()
      const release = createBarrier()
      const host = await startHost('current', nacl.box.keyPair(), {
        holdUpgrade:
          stage === 'hello'
            ? (conn) => {
                if (conn === 1) {
                  paused.release()
                  return release.promise
                }
                return undefined
              }
            : undefined,
        beforeReply:
          stage === 'ready' || stage === 'auth-reply'
            ? (conn, outbound) => {
                const target = stage === 'ready' ? 0 : 1
                if (conn === 1 && outbound === target) {
                  paused.release()
                  return release.promise
                }
                return undefined
              }
            : undefined
      })
      const conn = new RemoteRuntimeRequestConnection(host.connection)
      const abortFirst = new AbortController()
      const first = conn.request('status.ping', undefined, 5_000, abortFirst.signal)
      const second = conn.request('status.ping', undefined, 5_000)
      await paused.promise
      abortFirst.abort(new Error('caller cancelled'))
      await expect(first).rejects.toThrow('caller cancelled')
      await expect(ping(host)).resolves.toBe('pong')
      release.release()

      const res = await second
      conn.close()
      expect(res.ok).toBe(true)
      expect(host.requests.every((r) => r.endsWith('over v2'))).toBe(true)
    }
  )

  it('does not open a replacement v2 socket when the last request-connection waiter aborts', async () => {
    const paused = createBarrier()
    const release = createBarrier()
    const host = await startHost('current', nacl.box.keyPair(), {
      beforeReply: (conn, outbound) => {
        if (conn === 1 && outbound === 0) {
          paused.release()
          return release.promise
        }
        return undefined
      }
    })
    const conn = new RemoteRuntimeRequestConnection(host.connection)
    const abort = new AbortController()
    const req = conn.request('status.ping', undefined, 5_000, abort.signal)
    await paused.promise
    abort.abort(new Error('all cancelled'))
    await expect(req).rejects.toThrow('all cancelled')
    await expect(ping(host)).resolves.toBe('pong')
    release.release()
    await new Promise((r) => setImmediate(r))
    expect(host.connectionCount()).toBe(2)
    conn.close()
  })

  it.each(['hello', 'ready', 'auth-reply'] as const)(
    'replaces superseded legacy passthrough socket with v2 at %s stage without close callbacks',
    async (stage) => {
      const paused = createBarrier()
      const release = createBarrier()
      const host = await startHost('current', nacl.box.keyPair(), {
        holdUpgrade:
          stage === 'hello'
            ? (conn) => {
                if (conn === 1) {
                  paused.release()
                  return release.promise
                }
                return undefined
              }
            : undefined,
        beforeReply:
          stage === 'ready' || stage === 'auth-reply'
            ? (conn, outbound) => {
                const target = stage === 'ready' ? 0 : 1
                if (conn === 1 && outbound === target) {
                  paused.release()
                  return release.promise
                }
                return undefined
              }
            : undefined
      })
      const closes: unknown[] = []
      const texts: string[] = []
      const gotText = createBarrier()
      const passPromise = openRemoteRuntimePassthroughSocket(
        host.connection,
        [],
        {
          onText: (t) => {
            texts.push(t)
            gotText.release()
          },
          onBinary: () => {},
          onClose: (e) => closes.push(e)
        },
        { timeoutMs: 5_000 }
      )
      await paused.promise
      await expect(ping(host)).resolves.toBe('pong')
      release.release()

      const pass = await passPromise
      expect(
        pass.send(JSON.stringify({ id: 'p1', deviceToken: 'device-token', method: 'status.ping' }))
      ).toBe(true)
      await gotText.promise
      pass.close()
      expect(closes).toEqual([])
      expect(texts).toHaveLength(1)
      expect(host.requests.every((r) => r.endsWith('over v2'))).toBe(true)
    }
  )

  it('replaces a superseded legacy fallback attempt on own-socket and subscription dials once with v2', async () => {
    const paused = createBarrier()
    const release = createBarrier()
    let refuseFirstV2 = true
    const host = await startHost('current', nacl.box.keyPair(), {
      onHello: ({ connIndex, hello, ws }) => {
        if (connIndex === 1 && refuseFirstV2 && !hello.publicKeyB64) {
          refuseFirstV2 = false
          ws.close(4001, 'simulated older-host refusal')
          return true
        }
        return false
      },
      beforeReply: (conn, outbound) => {
        // conn 2 is the legacy fallback attempt; pause its e2ee_ready while conn 3 latches v2.
        if (conn === 2 && outbound === 0) {
          paused.release()
          return release.promise
        }
        return undefined
      }
    })
    const reqPromise = sendRemoteRuntimeRequestOnOwnSocket(
      host.connection,
      'status.ping',
      undefined,
      5_000
    )
    await paused.promise
    // Latch via a concurrent v2 dial on conn 3, then release conn 2's legacy ready.
    remoteRuntimeE2EEV2HostLatchStore().latch(host.connection.hostPublicKeyB64)
    release.release()

    const res = await reqPromise
    expect(res.ok).toBe(true)
    expect(host.requests).toEqual(['status.ping over v2'])

    // Now test subscription mid-dial replacement when policy starts on legacy (via fresh host).
    const subPaused = createBarrier()
    const subRelease = createBarrier()
    let subRefuseFirst = true
    const subHost = await startHost('current', nacl.box.keyPair(), {
      onHello: ({ connIndex, hello, ws }) => {
        if (connIndex === 1 && subRefuseFirst && !hello.publicKeyB64) {
          subRefuseFirst = false
          ws.close(4001, 'simulated older-host refusal')
          return true
        }
        return false
      },
      beforeReply: (conn, outbound) => {
        if (conn === 2 && outbound === 0) {
          subPaused.release()
          return subRelease.promise
        }
        return undefined
      }
    })
    const subErrors: unknown[] = []
    const subCloses: unknown[] = []
    const subPromise = subscribeRemoteRuntimeTransport(
      subHost.connection,
      'test.subscribe',
      undefined,
      5_000,
      {
        onResponse: () => {},
        onError: (e) => subErrors.push(e),
        onClose: () => subCloses.push('closed')
      }
    )
    await subPaused.promise
    remoteRuntimeE2EEV2HostLatchStore().latch(subHost.connection.hostPublicKeyB64)
    subRelease.release()
    const sub = await subPromise
    sub.close()
    expect(subErrors).toEqual([])
    expect(subCloses).toEqual([])
    expect(subHost.authFramings).toEqual(['v2'])
  })

  it('keeps genuine downgrade attacks strictly blocked and persists host latch across restarts', async () => {
    const keyPair = nacl.box.keyPair()
    const host = await startHost('current', keyPair)
    await expect(ping(host)).resolves.toBe('pong')
    await host.close()

    // Simulate backend/orcad restart: drop in-memory latch, reconfigure from persisted userDataPath.
    configureRemoteRuntimeE2EEV2HostLatch(null)
    configureRemoteRuntimeE2EEV2HostLatch(userDataPath)
    expect(createRemoteRuntimeClientHandshake(host.connection.hostPublicKeyB64).framing).toBe('v2')

    // Latched host returning legacy e2ee_ready to v2 hello must fail immediately with 0 legacy dials.
    const downgradeHost = await startHost('current', keyPair, {
      onHello: ({ ws }) => {
        ws.send(JSON.stringify({ type: 'e2ee_ready' }))
        return true
      }
    })
    await expect(ping(downgradeHost)).rejects.toThrow()
    expect(downgradeHost.connectionCount()).toBe(1)
    expect(downgradeHost.requests).toEqual([])
    await downgradeHost.close()

    // Latched host refusing v2 with 4001 while still advertising v2 token capabilities fails closed.
    const refusalHost = await startHost('current', keyPair, {
      onHello: ({ hello, ws }) => {
        if (!hello.publicKeyB64) {
          ws.close(4001, 'Fake v2 refusal')
          return true
        }
        return false
      }
    })
    await expect(ping(refusalHost)).rejects.toThrow(/E2EE v2/)
    await expect(
      subscribeRemoteRuntimeTransport(refusalHost.connection, 'test.subscribe', undefined, 5_000, {
        onResponse: () => {},
        onError: () => {}
      })
    ).rejects.toThrow()
    expect(refusalHost.requests.filter((r) => r.startsWith('test.subscribe'))).toEqual([])

    // latchedHostCheck handshakes must never trigger v2-latched replacement.
    const downgradeError = remoteRuntimeReadyError('downgrade_refused')!
    const checkHandshake = createRemoteRuntimeClientHandshake(host.connection.hostPublicKeyB64, {
      latchedHostCheck: true
    })
    expect(checkHandshake.v2Refusal(downgradeError)).toBeNull()

    // Unknown latch hydration (isLatched === null) fails closed and never triggers v2-latched.
    const unknownStore = remoteRuntimeE2EEV2HostLatchStore()
    const freshKey = Buffer.from(nacl.box.keyPair().publicKey).toString('base64')
    const unknownSpy = vi.spyOn(unknownStore, 'isLatched').mockReturnValue(null)
    try {
      const h = createRemoteRuntimeClientHandshake(freshKey)
      expect(() => h.helloText()).toThrow(/latched to E2EE v2/)
      expect(h.acceptReadyText(JSON.stringify({ type: 'e2ee_ready' }))).toBe('downgrade_refused')
      expect(h.v2Refusal(downgradeError)).toBeNull()
    } finally {
      unknownSpy.mockRestore()
    }
  })
})
