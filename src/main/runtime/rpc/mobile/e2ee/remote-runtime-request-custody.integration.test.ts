import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import nacl from 'tweetnacl'
import { WebSocketServer, type WebSocket } from 'ws'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { sendDesktopOneShotRequest } from '../../../../ipc/runtime-environments/requests/desktop-staged-reply-policy'
import { E2EEChannel } from './e2ee-channel'
import { errorResponse } from '../../responses/rpc-response'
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
  | 'close-preflight'
  | 'close-reply'
  | 'bad-reply'
  | 'lose-reply'
  | 'respond'
  | 'stage-reply'
  | 'old-runtime'
type SilentStage = 'handshake' | 'reply'

const params = { type: 'worker_done', from: 'term_worker', subject: 'Done' }
const envelope = { orchestrationRequestId: 'mutation_1', orchestrationCapability: 'test-proof' }

const openHosts: Host[] = []
let userDataPath = ''

async function startHost(...modes: HostMode[]): Promise<Host> {
  let stagedText = ''
  const keyPair = nacl.box.keyPair()
  const frames: Record<string, unknown>[] = []
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 })
  server.on('connection', (ws: WebSocket) => {
    const mode = modes.shift()
    if (mode === 'stall') {
      return
    }
    if (mode === 'close-handshake') {
      ws.once('message', () => ws.close(1011))
      return
    }
    const channel = new E2EEChannel(ws, {
      serverSecretKey: keyPair.secretKey,
      resolveAuthenticatedDevice: (candidate) =>
        candidate === 'device-token'
          ? {
              deviceId: 'device-1',
              scope: 'runtime',
              clientId: candidate,
              callerFingerprint: 'fingerprint',
              credentialRevision: 0,
              deviceToken: candidate
            }
          : null,
      onError: (code, reason) => ws.close(code, reason),
      onReady: () => {
        if (mode === 'stage-reply') {
          vi.advanceTimersByTime(1_200)
        }
      }
    })
    channel.onMessage((plaintext, reply) => {
      const frame: Record<string, unknown> = JSON.parse(plaintext)
      frames.push(frame)
      const meta = { id: frame.id, _meta: { runtimeId: 'r' } }
      if (mode === (frame.method === 'status.get' ? 'close-preflight' : 'close-reply')) {
        ws.close(1011)
      } else if (frame.method === 'status.get') {
        const capabilities = mode === 'old-runtime' ? [] : ['orchestration.replay-only-retry.v1']
        reply(JSON.stringify({ ...meta, ok: true, result: { capabilities } }))
      } else if (frame.method === 'rpc.readStagedReply') {
        reply(JSON.stringify({ ...meta, ok: true, result: { text: stagedText } }))
      } else if (mode === 'bad-reply') {
        reply('{not-json')
      } else if (mode === 'respond') {
        reply(JSON.stringify({ ...meta, ok: true, result: { sent: true } }))
      } else if (mode === 'stage-reply') {
        vi.advanceTimersByTime(100)
        stagedText = JSON.stringify({ ...meta, ok: true, result: { id: 'item' } })
        reply(
          JSON.stringify({
            ...meta,
            ok: false,
            error: {
              code: 'reply_staged',
              message: 'Staged',
              data: { replyId: 'reply', length: stagedText.length }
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
            if (stage === 'handshake' || frames.length > 0) {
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
  it('excludes slow authentication from the staged reply response budget', async () => {
    vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'] })
    try {
      const host = await startHost('stage-reply', 'respond')
      await expect(
        sendDesktopOneShotRequest(host.connection, {
          method: 'bots.items.owner.show',
          params: { id: 'item' },
          timeoutMs: 15_000,
          responseTimeoutMs: 1_000
        })
      ).resolves.toMatchObject({ ok: true, result: { id: 'item' } })
    } finally {
      vi.useRealTimers()
    }
  })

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
})

describe('a paired request whose connection fails', () => {
  const keyed = { ...envelope, orchestrationContractVersion: 1 }

  function failure(host: Host, callEnvelope?: typeof keyed): Promise<unknown> {
    return sendRemoteRuntimeRequestOnSocket(
      host.connection,
      'orchestration.send',
      params,
      2_000,
      callEnvelope,
      () => {}
    ).catch((error: unknown) => error)
  }

  it('marks a refused dial unsent', async () => {
    const host = await startHost()
    await host.close()

    expect(await failure(host, keyed)).toMatchObject({
      code: 'remote_runtime_unavailable',
      pairingStage: 'connect',
      data: { requestSent: false }
    })
  })

  it.each([
    ['close-handshake', 'keyed', keyed, 'connect', []],
    ['close-preflight', 'keyed', keyed, 'runtime', ['status.get']],
    ['close-preflight', 'unkeyed', undefined, 'runtime', ['status.get']]
  ] as const)('marks %s unsent for a %s request', async (mode, _, callEnvelope, stage, methods) => {
    const host = await startHost(mode)

    expect(await failure(host, callEnvelope)).toMatchObject({
      code: 'remote_runtime_unavailable',
      pairingStage: stage,
      data: { requestSent: false }
    })
    expect(host.frames.map(({ method }) => method)).toEqual(methods)
  })

  it.each([
    ['close-reply', 'remote_runtime_unavailable'],
    ['bad-reply', 'invalid_runtime_response']
  ] as const)('never marks %s unsent once the request was written', async (mode, code) => {
    const host = await startHost(mode)

    const error = await failure(host, keyed)
    expect(error).toMatchObject({ code, pairingStage: 'runtime' })
    expect(error).not.toHaveProperty('data.requestSent')
    expect(host.frames.map(({ method }) => method)).toEqual(['status.get', 'orchestration.send'])
  })
})

it('never tells a caller that its request was unsent because the next hop was', () => {
  const answer = (data: unknown) =>
    errorResponse('r', { runtimeId: 'local' }, 'remote_runtime_unavailable', 'lost', data).error

  expect(answer({ requestSent: false })).not.toHaveProperty('data')
  expect(answer({ requestSent: false, server: 'srv' }).data).toEqual({ server: 'srv' })
})
