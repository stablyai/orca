import { mkdtempSync, rmSync } from 'node:fs'
import { createServer, type AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import nacl from 'tweetnacl'
import { WebSocketServer, type WebSocket } from 'ws'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { E2EEChannel } from './e2ee-channel'
import { mapRuntimeError } from '../../responses/rpc-response'
import { RemoteRuntimeClientError } from '../../../../../shared/remote-runtime/remote-runtime-client-error'
import { HOST_KEY_MISMATCH_REASON } from '../../../../../shared/remote-runtime/requests/remote-runtime-request-frames'
import { sendRemoteRuntimeRequestOnSocket } from '../../../../../shared/remote-runtime/requests/remote-runtime-request-socket'
import type { RuntimeRequestSelection } from '../../../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import { configureRemoteRuntimeE2EEV2HostLatch } from '../../../../../shared/remote-runtime/e2ee/node/remote-runtime-e2ee-v2-host-latch'
import type { PairedRuntimeConnection } from '../../../../../shared/remote-runtime/pairing/paired-runtime-connection'

type Host = {
  connection: PairedRuntimeConnection
  frames: Record<string, unknown>[]
  /** Stops answering pings; resolves once the client's hello or request has arrived. */
  goSilentAt: (stage: SilentStage) => Promise<void>
  close: () => Promise<void>
}
type HostMode =
  | 'stall'
  | 'close-handshake'
  | 'close-auth'
  | 'close-preflight'
  | 'silent-preflight'
  | 'bad-preflight-reply'
  | 'bad-reply'
  | 'close-reply'
  | 'lose-reply'
  | 'respond'
  | 'stage-reply'
  | 'old-runtime'
type SilentStage = 'handshake' | 'preflight' | 'reply'

const params = { type: 'worker_done', from: 'term_worker', subject: 'Done' }
const envelope = { orchestrationRequestId: 'mutation_1', orchestrationCapability: 'test-proof' }

const openHosts: Host[] = []
let userDataPath = ''

async function startHost(...modes: HostMode[]): Promise<Host> {
  const keyPair = nacl.box.keyPair()
  const frames: Record<string, unknown>[] = []
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 })
  server.on('connection', (ws: WebSocket) => {
    const mode = modes.shift()
    if (mode === 'stall') {
      return
    }
    if (mode === 'close-handshake') {
      ws.once('message', () => ws.close(1011, 'handshake closed'))
      return
    }
    const channel = new E2EEChannel(ws, {
      serverSecretKey: keyPair.secretKey,
      resolveAuthenticatedDevice: (candidate) => {
        if (mode === 'close-auth') {
          ws.close(1011, 'auth closed')
          return null
        }
        return candidate === 'device-token'
          ? {
              deviceId: 'device-1',
              scope: 'runtime',
              clientId: candidate,
              callerFingerprint: 'fingerprint',
              credentialRevision: 0,
              deviceToken: candidate
            }
          : null
      },
      onError: (code, reason) => ws.close(code, reason),
      onReady: () => {}
    })
    channel.onMessage((plaintext, reply) => {
      const frame: Record<string, unknown> = JSON.parse(plaintext)
      frames.push(frame)
      const meta = { id: frame.id, _meta: { runtimeId: 'r' } }
      if (frame.method === 'status.get') {
        if (mode === 'close-preflight') {
          ws.close(1011, 'preflight closed')
          return
        }
        if (mode === 'silent-preflight') {
          return
        }
        if (mode === 'bad-preflight-reply') {
          reply('{not-json')
          return
        }
        const capabilities = mode === 'old-runtime' ? [] : ['orchestration.replay-only-retry.v1']
        reply(JSON.stringify({ ...meta, ok: true, result: { capabilities } }))
      } else if (mode === 'bad-reply') {
        reply('{not-json')
      } else if (mode === 'close-reply') {
        ws.close(1011, 'reply closed')
      } else if (mode === 'respond') {
        reply(JSON.stringify({ ...meta, ok: true, result: { sent: true } }))
      } else if (mode === 'stage-reply') {
        reply(
          JSON.stringify({
            ...meta,
            ok: false,
            error: {
              code: 'reply_staged',
              message: 'Staged',
              data: { replyId: 'reply', length: 1 }
            }
          })
        )
      }
    })
    ws.on('message', (data: Buffer) => channel.handleRawMessage(data.toString()))
  })
  await new Promise<void>((resolve) => server.once('listening', resolve))
  const address = server.address()
  const port = typeof address === 'object' && address ? address.port : 0
  const host: Host = {
    connection: {
      endpoint: `ws://127.0.0.1:${port}`,
      hostPublicKeyB64: Buffer.from(keyPair.publicKey).toString('base64'),
      credential: { kind: 'token', deviceToken: 'device-token' }
    },
    frames,
    goSilentAt: (stage) => {
      server.options.autoPong = false
      return new Promise((resolve) => {
        server.on('connection', (ws) =>
          ws.on('message', () => {
            if (
              stage === 'handshake' ||
              (stage === 'preflight' && frames.some((frame) => frame.method === 'status.get')) ||
              (stage === 'reply' && frames.some((frame) => frame.method !== 'status.get'))
            ) {
              resolve()
            }
          })
        )
      })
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

function send(host: Host) {
  return sendRemoteRuntimeRequestOnSocket(host.connection, 'orchestration.send', params, 2_000, {
    ...envelope,
    orchestrationContractVersion: 1
  })
}

function replay(host: Host, requestSelection: RuntimeRequestSelection) {
  return sendRemoteRuntimeRequestOnSocket(
    host.connection,
    'orchestration.send',
    params,
    2_000,
    { ...envelope, orchestrationContractVersion: 2 },
    () => {},
    undefined,
    [],
    requestSelection
  )
}

beforeEach(() => {
  userDataPath = mkdtempSync(join(tmpdir(), 'orca-request-custody-'))
  configureRemoteRuntimeE2EEV2HostLatch(userDataPath)
})

afterEach(async () => {
  await Promise.all(openHosts.splice(0).map((host) => host.close()))
  configureRemoteRuntimeE2EEV2HostLatch(null)
  rmSync(userDataPath, { recursive: true, force: true })
})

describe('a paired request that times out', () => {
  it('marks a pre-frame timeout unsent so the next request can be an ordinary send', async () => {
    const host = await startHost('stall', 'respond')

    await expect(send(host)).rejects.toMatchObject({
      code: 'runtime_timeout',
      data: { requestSent: false }
    })
    expect(host.frames).toEqual([])
    await expect(send(host)).resolves.toMatchObject({ ok: true })
    expect(host.frames).toMatchObject([
      { method: 'orchestration.send', params, ...envelope, orchestrationContractVersion: 1 }
    ])
  })

  it('keeps the key, payload and authority when replaying after a frame was written', async () => {
    const host = await startHost('lose-reply', 'respond')

    const error = await send(host).catch((failure: unknown) => failure)
    expect(error).toMatchObject({ code: 'runtime_timeout' })
    expect(error).not.toHaveProperty('data.requestSent')
    await expect(replay(host, { paramsForStatus: () => params })).resolves.toMatchObject({
      ok: true
    })

    expect(host.frames).toMatchObject([
      { method: 'orchestration.send', params, ...envelope, orchestrationContractVersion: 1 },
      { method: 'status.get' },
      { method: 'orchestration.send', params, ...envelope, orchestrationContractVersion: 2 }
    ])
    expect(new Set(host.frames.map(({ id }) => id)).size).toBe(3)
  })
})

describe('a paired request whose path dies silently', () => {
  // Only pings can tell this host from one that is still working: it never closes the socket.
  async function sendToSilentHost(stage: SilentStage): Promise<unknown> {
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date']
    })
    try {
      const host = await startHost(stage === 'handshake' ? 'stall' : 'lose-reply')
      const reached = host.goSilentAt(stage)
      const failure = sendRemoteRuntimeRequestOnSocket(
        host.connection,
        'orchestration.send',
        params,
        120_000,
        { ...envelope, orchestrationContractVersion: 1 }
      ).catch((error: unknown) => error)
      await reached
      await vi.advanceTimersByTimeAsync(120_000)
      return await failure
    } finally {
      vi.useRealTimers()
    }
  }

  it('reports a lost connection instead of waiting out the timeout', async () => {
    const error = await sendToSilentHost('reply')
    expect(error).toMatchObject({ code: 'remote_runtime_unavailable', pairingStage: 'runtime' })
    expect(error).not.toHaveProperty('data.requestSent')
  })

  it('marks a request lost during the handshake unsent', async () => {
    expect(await sendToSilentHost('handshake')).toMatchObject({
      code: 'remote_runtime_unavailable',
      data: { requestSent: false }
    })
  })

  it.each([
    ['keyed', { ...envelope, orchestrationContractVersion: 1 }],
    ['non-keyed', undefined]
  ])('marks a silent drop during status.get preflight unsent (%s)', async (_, callEnvelope) => {
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date']
    })
    try {
      const host = await startHost('silent-preflight')
      const reached = host.goSilentAt('preflight')
      const failure = sendRemoteRuntimeRequestOnSocket(
        host.connection,
        callEnvelope ? 'orchestration.send' : 'connector.leaveThread',
        params,
        120_000,
        callEnvelope,
        () => {}
      ).catch((error: unknown) => error)
      await reached
      await vi.advanceTimersByTimeAsync(120_000)
      expect(await failure).toMatchObject({
        code: 'remote_runtime_unavailable',
        pairingStage: 'runtime',
        data: { requestSent: false }
      })
      expect(host.frames.map((frame) => frame.method)).toEqual(['status.get'])
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('a paired request whose connection closes or errors before vs after sending', () => {
  it('marks an explicit handshake close unsent with connect pairingStage', async () => {
    const host = await startHost('close-handshake')
    const error = await sendRemoteRuntimeRequestOnSocket(
      host.connection,
      'orchestration.send',
      params,
      2_000,
      { ...envelope, orchestrationContractVersion: 1 }
    ).catch((failure: unknown) => failure)

    expect(error).toMatchObject({
      code: 'remote_runtime_unavailable',
      pairingStage: 'connect',
      data: { requestSent: false }
    })
    expect(host.frames).toEqual([])
  })

  it('marks a connect refusal (onError) unsent with connect pairingStage', async () => {
    const server = createServer()
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: TCP listener address is an object.
    const { port } = server.address() as AddressInfo
    await new Promise<void>((resolve) => server.close(() => resolve()))

    const keyPair = nacl.box.keyPair()
    const error = await sendRemoteRuntimeRequestOnSocket(
      {
        endpoint: `ws://127.0.0.1:${port}`,
        hostPublicKeyB64: Buffer.from(keyPair.publicKey).toString('base64'),
        credential: { kind: 'token', deviceToken: 'device-token' }
      },
      'orchestration.send',
      params,
      2_000,
      { ...envelope, orchestrationContractVersion: 1 }
    ).catch((failure: unknown) => failure)

    expect(error).toMatchObject({
      code: 'remote_runtime_unavailable',
      pairingStage: 'connect',
      data: { requestSent: false }
    })
  })

  it('marks an explicit close during auth (host-identity) unsent', async () => {
    const host = await startHost('close-auth')
    const error = await sendRemoteRuntimeRequestOnSocket(
      host.connection,
      'orchestration.send',
      params,
      2_000,
      { ...envelope, orchestrationContractVersion: 1 }
    ).catch((failure: unknown) => failure)

    expect(error).toMatchObject({
      code: 'remote_runtime_unavailable',
      pairingStage: 'host-identity',
      data: { requestSent: false }
    })
    expect(host.frames).toEqual([])
  })

  it.each([
    ['keyed', { ...envelope, orchestrationContractVersion: 1 }],
    ['non-keyed', undefined]
  ])('marks an explicit close during status.get preflight unsent (%s)', async (_, callEnvelope) => {
    const host = await startHost('close-preflight')
    const error = await sendRemoteRuntimeRequestOnSocket(
      host.connection,
      callEnvelope ? 'orchestration.send' : 'workspaceCleanup.runNow',
      params,
      2_000,
      callEnvelope,
      () => {}
    ).catch((failure: unknown) => failure)

    expect(error).toMatchObject({
      code: 'remote_runtime_unavailable',
      pairingStage: 'runtime',
      data: { requestSent: false }
    })
    expect(host.frames.map((frame) => frame.method)).toEqual(['status.get'])
  })

  it('leaves an explicit close after sending the target RPC without requestSent: false', async () => {
    const host = await startHost('close-reply')
    const error = await sendRemoteRuntimeRequestOnSocket(
      host.connection,
      'orchestration.send',
      params,
      2_000,
      { ...envelope, orchestrationContractVersion: 1 },
      () => {}
    ).catch((failure: unknown) => failure)

    expect(error).toMatchObject({
      code: 'remote_runtime_unavailable',
      pairingStage: 'runtime'
    })
    expect(error).not.toHaveProperty('data.requestSent')
    expect(host.frames.map((frame) => frame.method)).toEqual(['status.get', 'orchestration.send'])
  })

  it('strips downstream requestSent at the local runtime RPC response boundary while keeping other data', async () => {
    const host = await startHost('close-handshake')
    const downstream = await sendRemoteRuntimeRequestOnSocket(
      host.connection,
      'orchestration.federationRetain',
      { dispatchId: 'dispatch_1' },
      2_000,
      { ...envelope, orchestrationContractVersion: 1 }
    ).catch((failure: unknown) => failure)

    const mapped = mapRuntimeError('req-1', { runtimeId: 'local-runtime' }, downstream)
    expect(mapped).toMatchObject({
      ok: false,
      error: { code: 'remote_runtime_unavailable' }
    })
    expect(mapped.error).not.toHaveProperty('data')

    const withOtherFields = new RemoteRuntimeClientError(
      'remote_runtime_unavailable',
      'Downstream server closed before send.',
      { data: { requestSent: false, server: 'srv-1', reason: 'dial_refused' } }
    )
    const mappedWithOtherFields = mapRuntimeError(
      'req-2',
      { runtimeId: 'local-runtime' },
      withOtherFields
    )
    expect(mappedWithOtherFields.error).toMatchObject({
      code: 'remote_runtime_unavailable',
      data: { server: 'srv-1', reason: 'dial_refused' }
    })
    expect(mappedWithOtherFields.error.data).not.toHaveProperty('requestSent')
  })

  it('marks pre-send router errors unsent while preserving host_key_mismatch reason and keeping post-send invalid replies post-send', async () => {
    const mismatchHost = await startHost('respond')
    const wrongKey = Buffer.from(nacl.box.keyPair().publicKey).toString('base64')
    const mismatchError = await sendRemoteRuntimeRequestOnSocket(
      { ...mismatchHost.connection, hostPublicKeyB64: wrongKey },
      'orchestration.send',
      params,
      2_000,
      { ...envelope, orchestrationContractVersion: 1 }
    ).catch((failure: unknown) => failure)

    expect(mismatchError).toMatchObject({
      code: 'invalid_runtime_response',
      pairingStage: 'host-identity',
      data: { reason: HOST_KEY_MISMATCH_REASON, requestSent: false }
    })
    const mappedMismatch = mapRuntimeError('req-mismatch', { runtimeId: 'local' }, mismatchError)
    expect(mappedMismatch.error).toMatchObject({
      code: 'invalid_runtime_response',
      data: { reason: HOST_KEY_MISMATCH_REASON }
    })
    expect(mappedMismatch.error.data).not.toHaveProperty('requestSent')

    const preflightBadHost = await startHost('bad-preflight-reply')
    const preflightBadError = await sendRemoteRuntimeRequestOnSocket(
      preflightBadHost.connection,
      'orchestration.send',
      params,
      2_000,
      { ...envelope, orchestrationContractVersion: 1 },
      () => {}
    ).catch((failure: unknown) => failure)

    expect(preflightBadError).toMatchObject({
      code: 'invalid_runtime_response',
      pairingStage: 'runtime',
      data: { requestSent: false }
    })
    expect(preflightBadHost.frames.map((frame) => frame.method)).toEqual(['status.get'])

    const postSendBadHost = await startHost('bad-reply')
    const postSendBadError = await sendRemoteRuntimeRequestOnSocket(
      postSendBadHost.connection,
      'orchestration.send',
      params,
      2_000,
      { ...envelope, orchestrationContractVersion: 1 },
      () => {}
    ).catch((failure: unknown) => failure)

    expect(postSendBadError).toMatchObject({
      code: 'invalid_runtime_response',
      pairingStage: 'runtime'
    })
    expect(postSendBadError).not.toHaveProperty('data.requestSent')
    expect(postSendBadHost.frames.map((frame) => frame.method)).toEqual([
      'status.get',
      'orchestration.send'
    ])
  })
})
