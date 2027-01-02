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
import { RemoteRuntimeRequestConnection } from '#shared/remote-runtime/requests/remote-runtime-request-connection'
import { RemoteRuntimeSharedControlConnection } from '#shared/remote-runtime/control/remote-runtime-shared-control-connection'
import { RemoteRuntimeClientError } from '#shared/remote-runtime/remote-runtime-client-error'
import {
  configureRemoteRuntimeE2EEV2HostLatch,
  remoteRuntimeE2EEV2HostLatchStore
} from '../../../../../shared/remote-runtime/e2ee/node/remote-runtime-e2ee-v2-host-latch'
import type { PairedRuntimeConnection } from '../../../../../shared/remote-runtime/pairing/paired-runtime-connection'
import { RelayLink } from '../../../mobile-desktop-relay/mobile-desktop-relay-link'
import { openRelayedPhoneSocket } from '../../../mobile-desktop-relay/relayed-phone-socket'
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
  /** The framing of every hello, one per socket that got that far. */
  hellos: ('legacy' | 'v2')[]
  sockets: { opened: number; live: () => number }
  on: { connect?: () => void; hello?: (ws: WebSocket) => void | Promise<'drop' | void> }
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
  const hellos: TestHost['hellos'] = []
  const on: TestHost['on'] = {}
  let rejectedCiphersHellos = 0
  const hostCapabilities =
    kind === 'current'
      ? [E2EE_V2_TOKEN_CAPABILITIES_RUNTIME_CAPABILITY, E2EE_V2_AES256GCM_RUNTIME_CAPABILITY]
      : kind === 'v2-without-aes-gcm'
        ? [E2EE_V2_TOKEN_CAPABILITIES_RUNTIME_CAPABILITY]
        : []
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 })
  const sockets = { opened: 0, live: () => server.clients.size }
  server.on('connection', (ws: WebSocket) => {
    sockets.opened += 1
    on.connect?.()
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
    ws.on('message', async (data: Buffer) => {
      const text = data.toString()
      if (!sawHello) {
        sawHello = true
        const hello = JSON.parse(text)
        hellos.push(hello.publicKeyB64 ? 'legacy' : 'v2')
        if ((await on.hello?.(ws)) === 'drop') {
          return
        }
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
    hellos,
    sockets,
    on,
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
  vi.useRealTimers()
  await Promise.all(openHosts.splice(0).map((host) => host.close()))
  configureRemoteRuntimeE2EEV2HostLatch(null)
  rmSync(userDataPath, { recursive: true, force: true })
})

describe('remote runtime client E2EE framing', () => {
  // A long-lived opener picks legacy, then another connection proves v2 before this one signs in.
  const prove = (host: TestHost) => () =>
    remoteRuntimeE2EEV2HostLatchStore().latch(host.connection.hostPublicKeyB64)
  const openers: Record<
    string,
    (host: TestHost, timeoutMs: number, signal?: AbortSignal) => Promise<unknown>
  > = {
    subscription: (host, timeoutMs, signal) =>
      new Promise((resolve, reject) => {
        subscribeRemoteRuntimeTransport(
          host.connection,
          'test.call',
          undefined,
          timeoutMs,
          { onResponse: resolve, onError: reject },
          { signal }
        ).catch(reject)
      }),
    pooled: (host, timeoutMs, signal) =>
      new RemoteRuntimeRequestConnection(host.connection).request(
        'test.call',
        undefined,
        timeoutMs,
        signal
      ),
    shared: (host, timeoutMs, signal) => {
      const control = new RemoteRuntimeSharedControlConnection(host.connection)
      return control
        .request('test.call', undefined, timeoutMs, undefined, signal)
        .finally(() => control.close())
    },
    'one-off': (host, timeoutMs, signal) => {
      // An unproven host refused v2 before, so this dial picks legacy first.
      createRemoteRuntimeClientHandshake(host.connection.hostPublicKeyB64, {
        probeV2: true
      }).v2Refusal(
        new RemoteRuntimeClientError('remote_runtime_unavailable', 'refused', { closeCode: 4001 })
      )
      return sendRemoteRuntimeRequestOnSocket(
        host.connection,
        'test.call',
        undefined,
        timeoutMs,
        undefined,
        undefined,
        signal
      )
    },
    'relayed phone': (host, timeoutMs, signal) =>
      new Promise((resolve, reject) => {
        const link = new RelayLink(
          'env-1',
          {
            connectionId: 'phone-connection',
            deviceId: 'phone',
            deviceToken: 'phone-token',
            clientCapabilities: () => [],
            reply: resolve,
            sendBinary: () => true
          },
          () => 1,
          (opening) =>
            openRelayedPhoneSocket(
              opening,
              {
                environmentId: 'env-1',
                fence: 'fence',
                pairing: {
                  v: 2,
                  endpoint: host.connection.endpoint,
                  deviceToken: 'device-token',
                  publicKeyB64: host.connection.hostPublicKeyB64
                }
              },
              { token: 'device-token', deviceId: 'phone' },
              { refused: new Set() },
              () => !signal?.aborted,
              reject
            ),
          timeoutMs
        )
        const disconnect = () => link.abortController.abort()
        signal?.addEventListener('abort', disconnect)
        if (signal?.aborted) {
          disconnect()
        }
        link.opened.then(({ socket }) => {
          link.replies.noteForwarded('phone-1', { method: 'test.call' })
          socket.send(JSON.stringify({ id: 'phone-1', method: 'test.call' }))
        }, reject)
      })
  }

  it.each(
    Object.keys(openers).flatMap((opener) =>
      (['connect', 'hello'] as const).map((stage) => [opener, stage] as const)
    )
  )('starts a %s over on v2 when the host is proven at its %s', async (opener, stage) => {
    const host = await startHost('current')
    host.on[stage] = prove(host)

    await openers[opener](host, 8_000)

    expect(host.hellos).toEqual(stage === 'connect' ? ['v2'] : ['legacy', 'v2'])
    expect(host.sockets.opened).toBe(2)
    expect(host.authFramings).toEqual(['v2'])
    expect(host.requests).toEqual(['test.call over v2'])
  })

  // A one-off gets a fresh limit per dial, as its other redials do.
  it.each(Object.keys(openers).filter((opener) => opener !== 'one-off'))(
    'ends an overdue %s restart at its first limit and sends nothing',
    async (opener) => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance', 'Date'] })
      const host = await startHost('current')
      const waiting = Promise.withResolvers<void>()
      const answer = Promise.withResolvers<void>()
      const restarted = Promise.withResolvers<void>()
      host.on.hello = async () => {
        if (host.hellos.at(-1) === 'v2') {
          restarted.resolve()
          return 'drop'
        }
        waiting.resolve()
        await answer.promise
        return prove(host)()
      }
      const failure = vi.fn()
      const ended = openers[opener](host, 5_000).catch(failure)
      await waiting.promise
      await vi.advanceTimersByTimeAsync(3_000)
      answer.resolve()
      await Promise.race([restarted.promise, ended])
      await vi.advanceTimersByTimeAsync(1_900)
      expect(failure).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(200)
      expect(String(failure.mock.calls[0]?.[0])).toMatch(/timed out/i)

      vi.useRealTimers()
      await vi.waitFor(() => expect(host.sockets.live()).toBe(0), { timeout: 5_000 })
      expect(host.hellos).toEqual(['legacy', 'v2'])
      expect(host.authFramings).toEqual([])
    }
  )

  // A shared control belongs to all its callers; the next test covers one of them leaving.
  it.each([
    ['relayed phone', 'before it dials', 0],
    ['relayed phone', 'before its restart', 1],
    ['relayed phone', 'during its restart', 2],
    ['subscription', 'during its restart', 2],
    ['pooled', 'during its restart', 2],
    ['one-off', 'during its restart', 2]
  ] as const)('sends nothing for a %s cancelled %s', async (opener, _when, dials) => {
    const host = await startHost('current')
    const cancel = new AbortController()
    host.on.hello = () => {
      if (host.hellos.length === dials) {
        cancel.abort(new Error('cancelled'))
      }
      prove(host)()
    }
    if (dials === 0) {
      cancel.abort(new Error('cancelled'))
    }

    await expect(openers[opener](host, 8_000, cancel.signal)).rejects.toThrow()

    await vi.waitFor(() => expect(host.sockets.live()).toBe(0), { timeout: 5_000 })
    expect(host.hellos).toEqual(['legacy', 'v2'].slice(0, dials))
    expect(host.sockets.opened).toBe(dials)
    expect(host.authFramings).toEqual([])
    expect(host.requests).toEqual([])
  })

  it('keeps a shared control restarting for the caller that stays', async () => {
    const host = await startHost('current')
    const cancel = new AbortController()
    host.on.hello = () => {
      if (host.hellos.at(-1) === 'v2') {
        cancel.abort(new Error('cancelled'))
      }
      prove(host)()
    }
    const control = new RemoteRuntimeSharedControlConnection(host.connection)
    try {
      const leaving = control.request('test.left', undefined, 8_000, undefined, cancel.signal)
      const staying = control.request('test.stayed', undefined, 8_000)
      await expect(leaving).rejects.toThrow('cancelled')
      await expect(staying).resolves.toMatchObject({ result: 'pong' })
      expect(host.requests).toEqual(['test.stayed over v2'])
    } finally {
      control.close()
    }
  })

  it.each(['subscription', 'pooled'])(
    'restarts a %s once: no legacy after a faked refusal, no loop on a second change',
    async (opener) => {
      const refusing = await startHost('current')
      refusing.on.hello = async (ws) => {
        if (refusing.hellos.at(-1) === 'legacy') {
          return prove(refusing)()
        }
        ws.close(4001, 'Invalid e2ee_hello')
        return 'drop'
      }
      await expect(openers[opener](refusing, 5_000)).rejects.toThrow()
      expect(refusing.hellos).toEqual(['legacy', 'v2'])

      const flapping = await startHost('current')
      let proven = true
      // Unproven when each dial picks its framing, proven again when that dial's own check runs.
      vi.spyOn(remoteRuntimeE2EEV2HostLatchStore(), 'isLatched').mockImplementation(
        () => (proven = !proven)
      )
      await expect(openers[opener](flapping, 5_000)).rejects.toThrow()
      expect(flapping.sockets.opened).toBe(2)
      expect(flapping.hellos).toEqual([])
    }
  )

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
})
